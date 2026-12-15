#import "ArtssAudioBridge.h"
#import <AVFoundation/AVFoundation.h>
#include "../engine/RealtimeAudioEngine.hpp"
#include <cmath>
#include <memory>

@implementation ArtssAudioBridge {
  std::unique_ptr<artss::engine::RealtimeAudioEngine> _cppEngine;
  AVAudioEngine *_avEngine;
  AVAudioSourceNode *_sourceNode;
}

- (instancetype)init {
  if (self = [super init]) {
    _cppEngine = std::make_unique<artss::engine::RealtimeAudioEngine>();
    _avEngine = [[AVAudioEngine alloc] init];
  }
  return self;
}

- (BOOL)startEngineWithSampleRate:(double)sampleRate bufferFrames:(NSUInteger)bufferFrames {
  _cppEngine->prepare(sampleRate, static_cast<std::size_t>(bufferFrames));
  AVAudioFormat *fmt = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:sampleRate channels:2];
  auto *rawEngine = _cppEngine.get();

  _sourceNode = [[AVAudioSourceNode alloc]
      initWithFormat:fmt
         renderBlock:^OSStatus(BOOL *isSilence,
                               const AudioTimeStamp *timestamp,
                               AVAudioFrameCount frameCount,
                               AudioBufferList *outputData) {
           (void)isSilence;
           (void)timestamp;
           if (outputData->mNumberBuffers >= 2) {
             float *outL = static_cast<float *>(outputData->mBuffers[0].mData);
             float *outR = static_cast<float *>(outputData->mBuffers[1].mData);
             rawEngine->processBlock(outL, outR, static_cast<std::size_t>(frameCount));
           }
           return noErr;
         }];

  [_avEngine attachNode:_sourceNode];
  [_avEngine connect:_sourceNode to:_avEngine.mainMixerNode format:fmt];
  NSError *err = nil;
  return [_avEngine startAndReturnError:&err];
}

- (void)stopEngine {
  [_avEngine stop];
}

- (void)setDeck:(uint8_t)deckIndex playing:(BOOL)playing {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckPlay, deckIndex, playing ? 1.0f : 0.0f};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setDeck:(uint8_t)deckIndex volume:(float)volume {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckVolume, deckIndex, volume};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setDeck:(uint8_t)deckIndex pitchPercent:(float)pitchPercent {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckPitch, deckIndex, pitchPercent};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setDeck:(uint8_t)deckIndex eqLow:(float)low mid:(float)mid high:(float)high
        killLow:(BOOL)killLow killMid:(BOOL)killMid killHigh:(BOOL)killHigh {
  uint8_t flags = (killLow ? 1u : 0u) | (killMid ? 2u : 0u) | (killHigh ? 4u : 0u);
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckEq, deckIndex, low, mid, high, flags};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setDeck:(uint8_t)deckIndex colorFilter:(float)pos01 {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckFilter, deckIndex, pos01};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setCrossfader:(float)pos01 {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetCrossfader, 0, pos01};
  _cppEngine->enqueueCommand(cmd);
}

- (void)syncDeck:(uint8_t)deckIndex {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SyncDecks, deckIndex};
  _cppEngine->enqueueCommand(cmd);
}

- (void)setDeck:(uint8_t)deckIndex loopBeats:(float)beats {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SetDeckLoop, deckIndex, beats};
  _cppEngine->enqueueCommand(cmd);
}

- (void)scaleDeck:(uint8_t)deckIndex loopFactor:(float)factor {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::ScaleDeckLoop, deckIndex, factor};
  _cppEngine->enqueueCommand(cmd);
}

- (void)swapBass {
  artss::engine::EngineCommand cmd{artss::engine::CommandType::SwapBass, 0, 0.0f};
  _cppEngine->enqueueCommand(cmd);
}

- (float)deckVuLevel:(uint8_t)deckIndex {
  const auto tel = _cppEngine->readTelemetry();
  return tel.decks[deckIndex <= 1 ? deckIndex : 0].vuPeak;
}

- (float)masterPeakDb {
  const auto tel = _cppEngine->readTelemetry();
  const float pk = std::max(tel.master.peakL, tel.master.peakR);
  return (pk > 1e-6f) ? 20.0f * std::log10(pk) : -96.0f;
}

@end
