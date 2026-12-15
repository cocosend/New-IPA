#pragma once

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * Objective-C++ Bridge exposing ARTSS C++20 RealtimeAudioEngine to Swift / SwiftUI (iOS Core Audio).
 */
@interface ArtssAudioBridge : NSObject

- (BOOL)startEngineWithSampleRate:(double)sampleRate bufferFrames:(NSUInteger)bufferFrames;
- (void)stopEngine;

- (void)setDeck:(uint8_t)deckIndex playing:(BOOL)playing;
- (void)setDeck:(uint8_t)deckIndex volume:(float)volume;
- (void)setDeck:(uint8_t)deckIndex pitchPercent:(float)pitchPercent;
- (void)setDeck:(uint8_t)deckIndex eqLow:(float)low mid:(float)mid high:(float)high
        killLow:(BOOL)killLow killMid:(BOOL)killMid killHigh:(BOOL)killHigh;
- (void)setDeck:(uint8_t)deckIndex colorFilter:(float)pos01;
- (void)setCrossfader:(float)pos01;
- (void)syncDeck:(uint8_t)deckIndex;
- (void)setDeck:(uint8_t)deckIndex loopBeats:(float)beats;
- (void)scaleDeck:(uint8_t)deckIndex loopFactor:(float)factor;
- (void)swapBass;

- (float)deckVuLevel:(uint8_t)deckIndex;
- (float)masterPeakDb;

@end

NS_ASSUME_NONNULL_END
