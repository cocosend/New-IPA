#ifndef ARTSS_FX_RACK_V4_HPP
#define ARTSS_FX_RACK_V4_HPP

#include <array>
#include <cstdint>

namespace artss::v4::fx {

inline constexpr uint32_t kMaxFxDelaySamplesV4 = 96000u;

enum class FxModeV4 : uint32_t {
    Bypass = 0,
    DubTapeEcho = 1,
    WashOutReverb = 2,
    JetFlanger = 3,
    StereoPhaser = 4,
    Bitcrusher = 5,
    RhythmicGate = 6,
    SlipRoll = 7,
    VinylBrakeMacro = 8
};

class FxRackProcessorV4 {
public:
    void init(float sampleRate) noexcept;
    void setParams(FxModeV4 mode, float x, float y, float bpm, bool freeze, bool hold, bool active) noexcept;
    void process(float* left, float* right, uint32_t frameCount) noexcept;

private:
    float sampleRate_{48000.0f};
    FxModeV4 mode_{FxModeV4::Bypass};
    float x_{0.5f};
    float y_{0.5f};
    float bpm_{128.0f};
    bool freeze_{false};
    bool hold_{false};
    bool active_{false};
    float wetSmoothed_{0.0f};
    float lfoPhase_{0.0f};
    float gatePhase_{0.0f};
    uint32_t writeIdx_{0u};
    uint32_t rollIdx_{0u};
    uint32_t crushCount_{0u};
    float holdL_{0.0f}, holdR_{0.0f};
    std::array<float, kMaxFxDelaySamplesV4> bufL_{};
    std::array<float, kMaxFxDelaySamplesV4> bufR_{};
    std::array<float, 4> apL_{};
    std::array<float, 4> apR_{};
};

} // namespace artss::v4::fx

#endif
