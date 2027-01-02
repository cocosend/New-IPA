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
    VinylBrakeMacro = 8,
    DubDelay = 9,
    SpiralPitchEcho = 10,
    HallShimmer = 11,
    DualResonantFilter = 12,
    SweepFilter = 13,
    ChorusDoubler = 14,
    NoiseRiserSweep = 15,
    PitchShifter = 16,
    Backspin = 17
};

class FxRackProcessorV4 {
public:
    void init(float sampleRate) noexcept;
    void setParams(FxModeV4 mode, float x, float y, float bpm, bool freeze, bool hold, bool active) noexcept;
    void setRollParams(float rollBeats, bool slipMode, bool hold, bool active) noexcept;
    void setStemParams(float drums, float harmonic, float vocals, bool stemzPlus) noexcept;
    void releaseAll() noexcept;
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
    uint32_t noiseRng_{0x9E3779B9u};
    float holdL_{0.0f}, holdR_{0.0f};
    float lpL_{0.0f}, lpR_{0.0f}, bpL_{0.0f}, bpR_{0.0f};

    // Beat Roll state (1/32 .. 4 beats) + Hands-Free Hold
    float rollBeats_{0.25f};
    bool rollSlip_{true};
    bool rollHold_{false};
    bool rollActive_{false};
    float rollWetSmoothed_{0.0f};

    // Stemz / Stemz+ state (Drums, Harmonic, Vocals)
    float stemDrums_{1.0f};
    float stemHarmonic_{1.0f};
    float stemVocals_{1.0f};
    bool stemzPlus_{false};
    float stemLowL_{0.0f}, stemLowR_{0.0f};
    float stemMidLpL_{0.0f}, stemMidLpR_{0.0f};
    float stemPrevL_{0.0f}, stemPrevR_{0.0f};

    std::array<float, kMaxFxDelaySamplesV4> bufL_{};
    std::array<float, kMaxFxDelaySamplesV4> bufR_{};
    std::array<float, 4> apL_{};
    std::array<float, 4> apR_{};
};

} // namespace artss::v4::fx

#endif
