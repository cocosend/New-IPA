import { registerSW } from 'virtual:pwa-register';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PwaStatusSnapshot {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isOnline: boolean;
  offlineReady: boolean;
  updateAvailable: boolean;
}

type PwaListener = (snapshot: PwaStatusSnapshot) => void;

export class PwaLifecycleService {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private isInstalled = false;
  private isIOS = false;
  private isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private offlineReady = false;
  private updateAvailable = false;
  private listeners = new Set<PwaListener>();
  private started = false;

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    const standaloneMatch =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    this.isInstalled = Boolean(standaloneMatch);

    const ua = window.navigator.userAgent.toLowerCase();
    this.isIOS =
      /iphone|ipad|ipod/.test(ua) || (ua.includes('macintosh') && 'ontouchend' in document);

    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      this.deferredPrompt = e as BeforeInstallPromptEvent;
      this.emit();
    });

    window.addEventListener('appinstalled', () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      this.emit();
    });

    window.addEventListener('online', () => {
      this.isOnline = true;
      this.emit();
    });

    window.addEventListener('offline', () => {
      this.isOnline = false;
      this.emit();
    });

    try {
      registerSW({
        immediate: true,
        onOfflineReady: () => {
          this.offlineReady = true;
          this.emit();
        },
        onNeedRefresh: () => {
          this.updateAvailable = true;
          this.emit();
        },
      });
    } catch {
      // Dev iframe without SW support
    }
  }

  public getSnapshot(): PwaStatusSnapshot {
    return {
      isInstallable: Boolean(this.deferredPrompt),
      isInstalled: this.isInstalled,
      isIOS: this.isIOS,
      isOnline: this.isOnline,
      offlineReady: this.offlineReady,
      updateAvailable: this.updateAvailable,
    };
  }

  public subscribe(listener: PwaListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async promptInstall(): Promise<boolean> {
    if (!this.deferredPrompt) return false;
    await this.deferredPrompt.prompt();
    const res = await this.deferredPrompt.userChoice;
    this.deferredPrompt = null;
    this.emit();
    return res.outcome === 'accepted';
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

export const pwaService = new PwaLifecycleService();
