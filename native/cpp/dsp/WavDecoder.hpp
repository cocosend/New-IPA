#pragma once

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>

namespace artss::dsp {

struct DecodedStereoWav {
  std::vector<float> left{};
  std::vector<float> right{};
  uint32_t sampleRate{48000};
  uint16_t sourceChannels{0};
  uint16_t bitsPerSample{0};
  bool valid{false};
};

namespace detail {

inline uint16_t readLe16(const uint8_t* p) noexcept {
  return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

inline uint32_t readLe32(const uint8_t* p) noexcept {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

inline uint32_t readBe32(const uint8_t* p) noexcept {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

inline float readFloat32Le(const uint8_t* p) noexcept {
  const uint32_t bits = readLe32(p);
  float val = 0.0f;
  std::memcpy(&val, &bits, sizeof(float));
  return val;
}

inline float readFloat64Le(const uint8_t* p) noexcept {
  const uint64_t lo = readLe32(p);
  const uint64_t hi = readLe32(p + 4);
  const uint64_t bits = lo | (hi << 32);
  double val = 0.0;
  std::memcpy(&val, &bits, sizeof(double));
  return static_cast<float>(val);
}

} // namespace detail

/**
 * Pure C++20 RIFF / RF64 WAV Decoder (non-realtime loader thread).
 * Supports 8/16/24/32-bit PCM, 32/64-bit IEEE Float, WAVE_FORMAT_EXTENSIBLE,
 * streaming/zero-size data chunks, and multi-channel downmix to stereo.
 */
class WavDecoder {
public:
  static DecodedStereoWav decode(const uint8_t* bytes, std::size_t sizeBytes) {
    DecodedStereoWav out{};
    if (!bytes || sizeBytes < 44) return out;

    const uint32_t riffTag = detail::readBe32(bytes);
    const uint32_t waveTag = detail::readBe32(bytes + 8);
    if ((riffTag != 0x52494646u && riffTag != 0x52463634u) || waveTag != 0x57415645u) {
      return out;
    }

    uint16_t audioFormat = 1;
    uint16_t numChannels = 2;
    uint32_t sampleRate = 48000;
    uint16_t bitsPerSample = 16;
    std::size_t dataOffset = 0;
    std::size_t dataLength = 0;
    bool foundFmt = false;
    bool foundData = false;

    std::size_t offset = 12;
    while (offset + 8 <= sizeBytes) {
      const uint32_t chunkId = detail::readBe32(bytes + offset);
      const uint32_t chunkSize = detail::readLe32(bytes + offset + 4);
      const std::size_t payloadStart = offset + 8;

      if (chunkId == 0x666d7420u && payloadStart + 16 <= sizeBytes) {
        audioFormat = detail::readLe16(bytes + payloadStart);
        numChannels = std::max<uint16_t>(1, detail::readLe16(bytes + payloadStart + 2));
        sampleRate = std::clamp<uint32_t>(detail::readLe32(bytes + payloadStart + 4), 8000u, 384000u);
        bitsPerSample = detail::readLe16(bytes + payloadStart + 14);
        if (audioFormat == 0xFFFEu && chunkSize >= 40 && payloadStart + 26 <= sizeBytes) {
          audioFormat = detail::readLe16(bytes + payloadStart + 24);
        }
        foundFmt = true;
      } else if (chunkId == 0x64617461u) {
        dataOffset = payloadStart;
        const std::size_t remaining = sizeBytes - payloadStart;
        dataLength = (chunkSize == 0 || chunkSize == 0xFFFFFFFFu)
            ? remaining
            : std::min<std::size_t>(chunkSize, remaining);
        foundData = true;
        break;
      }

      const std::size_t padded = static_cast<std::size_t>(chunkSize) + (chunkSize & 1u);
      if (padded > sizeBytes - payloadStart) break;
      offset = payloadStart + padded;
    }

    if (!foundFmt || !foundData || dataLength == 0) return out;
    if (audioFormat != 1 && audioFormat != 3) return out;

    const std::size_t bytesPerSample = bitsPerSample / 8;
    if (bytesPerSample == 0 || bytesPerSample > 8) return out;

    const std::size_t frameStride = bytesPerSample * numChannels;
    if (frameStride == 0) return out;
    const std::size_t frameCount = dataLength / frameStride;
    if (frameCount == 0) return out;

    out.left.resize(frameCount);
    out.right.resize(frameCount);
    out.sampleRate = sampleRate;
    out.sourceChannels = numChannels;
    out.bitsPerSample = bitsPerSample;

    const uint8_t* ptr = bytes + dataOffset;
    for (std::size_t i = 0; i < frameCount; ++i) {
      float ch0 = 0.0f;
      float ch1 = 0.0f;
      for (uint16_t c = 0; c < numChannels; ++c) {
        float sample = 0.0f;
        if (audioFormat == 3 && bitsPerSample == 32) {
          sample = detail::readFloat32Le(ptr);
        } else if (audioFormat == 3 && bitsPerSample == 64) {
          sample = detail::readFloat64Le(ptr);
        } else if (bitsPerSample == 16) {
          const auto s16 = static_cast<int16_t>(detail::readLe16(ptr));
          sample = static_cast<float>(s16) / 32768.0f;
        } else if (bitsPerSample == 24) {
          const int32_t raw = static_cast<int32_t>(ptr[0]) |
                              (static_cast<int32_t>(ptr[1]) << 8) |
                              (static_cast<int32_t>(ptr[2]) << 16);
          const int32_t signedVal = (raw & 0x800000) ? (raw | ~0xFFFFFF) : raw;
          sample = static_cast<float>(signedVal) / 8388608.0f;
        } else if (bitsPerSample == 8) {
          sample = (static_cast<float>(ptr[0]) - 128.0f) / 128.0f;
        } else if (bitsPerSample == 32) {
          const auto s32 = static_cast<int32_t>(detail::readLe32(ptr));
          sample = static_cast<float>(static_cast<double>(s32) / 2147483648.0);
        }
        ptr += bytesPerSample;
        if (c == 0) ch0 = sample;
        else if (c == 1) ch1 = sample;
      }
      out.left[i] = ch0;
      out.right[i] = (numChannels > 1) ? ch1 : ch0;
    }

    out.valid = true;
    return out;
  }
};

} // namespace artss::dsp
