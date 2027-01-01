#include "ArtssCppPhysicsCore.hpp"
#include <cmath>

namespace artss::physics {

void stepJogPhysics240Hz(JogPhysicsState& state, double dtSeconds) noexcept {
    if (!std::isfinite(dtSeconds) || dtSeconds <= 0.0) return;
    const double clampedDt = dtSeconds > kMaxDt ? kMaxDt : dtSeconds;
    state.accumulator += clampedDt;

    while (state.accumulator >= kFixedDt) {
        if (!state.isScratching) {
            if (state.isPlaying) {
                const double targetOmega = kOmega0 * (1.0 + state.pitchDelta);
                state.angularVelocity += (targetOmega - state.angularVelocity) * kMotorLockIn * kFixedDt;
            } else {
                state.angularVelocity -= state.angularVelocity * kSlipDecay * kFixedDt;
                if (std::abs(state.angularVelocity) < kCoulombStop) {
                    state.angularVelocity = 0.0;
                }
            }
            state.angleRad += state.angularVelocity * kFixedDt;
        }
        state.accumulator -= kFixedDt;
    }
}

} // namespace artss::physics

extern "C" {

double artss_cpp_step_jog_angle(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying) {
    artss::physics::JogPhysicsState state;
    state.angleRad = std::isfinite(currentAngle) ? currentAngle : 0.0;
    state.angularVelocity = std::isfinite(angularVelocity) ? angularVelocity : 0.0;
    state.isPlaying = isPlaying;
    artss::physics::stepJogPhysics240Hz(state, dtSeconds);
    return state.angleRad;
}

}
