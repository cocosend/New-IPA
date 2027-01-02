#ifndef ARTSS_PHYSICS_ENGINE_V4_HPP
#define ARTSS_PHYSICS_ENGINE_V4_HPP

#include <cstdint>

namespace artss::v4::physics {

inline constexpr double kOmega0V4 = 3.490658503988659;
inline constexpr double kFixedDtV4 = 1.0 / 240.0;
inline constexpr double kMaxDtV4 = 0.05;
inline constexpr double kMotorLockV4 = 8.57;
inline constexpr double kSlipDecayV4 = 1.54;
inline constexpr double kCoulombStopV4 = 0.08;

struct JogStateV4 {
    double angleRad{0.0};
    double angularVelocity{0.0};
    double pitchDelta{0.0};
    double accumulator{0.0};
    double brakeDurationSec{1.2};
    bool isPlaying{false};
    bool isScratching{false};
    bool isBraking{false};
};

void stepJog240HzV4(JogStateV4& state, double dtSeconds) noexcept;
double interpolateSubframeAngleV4(const JogStateV4& state) noexcept;

} // namespace artss::v4::physics

#endif
