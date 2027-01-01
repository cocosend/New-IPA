#ifndef ARTSS_CPP_PHYSICS_CORE_HPP
#define ARTSS_CPP_PHYSICS_CORE_HPP

#include <cstdint>

namespace artss::physics {

inline constexpr double kOmega0 = 3.490658503988659; // 33 1/3 RPM
inline constexpr double kFixedDt = 1.0 / 240.0;
inline constexpr double kMaxDt = 0.05;
inline constexpr double kMotorLockIn = 8.57;
inline constexpr double kSlipDecay = 1.54;
inline constexpr double kCoulombStop = 0.08;

struct JogPhysicsState {
    double angleRad{0.0};
    double angularVelocity{0.0};
    double pitchDelta{0.0};
    bool isPlaying{false};
    bool isScratching{false};
    double accumulator{0.0};
};

void stepJogPhysics240Hz(JogPhysicsState& state, double dtSeconds) noexcept;

} // namespace artss::physics

extern "C" {
    double artss_cpp_step_jog_angle(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying);
}

#endif /* ARTSS_CPP_PHYSICS_CORE_HPP */
