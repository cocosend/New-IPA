#include "ArtssPhysicsEngineV4.hpp"
#include <cmath>

namespace artss::v4::physics {

void stepJog240HzV4(JogStateV4& state, double dtSeconds) noexcept {
    if (!std::isfinite(dtSeconds) || dtSeconds <= 0.0) return;
    const double clampedDt = dtSeconds > kMaxDtV4 ? kMaxDtV4 : dtSeconds;
    state.accumulator += clampedDt;

    while (state.accumulator >= kFixedDtV4) {
        if (!state.isScratching) {
            if (state.isBraking) {
                const double dur = state.brakeDurationSec < 0.2 ? 0.2 : (state.brakeDurationSec > 4.0 ? 4.0 : state.brakeDurationSec);
                const double decayRate = 3.2 / dur;
                state.angularVelocity -= state.angularVelocity * decayRate * kFixedDtV4;
                if (std::abs(state.angularVelocity) < kCoulombStopV4) {
                    state.angularVelocity = 0.0;
                    state.isBraking = false;
                }
            } else if (state.isPlaying) {
                const double targetOmega = kOmega0V4 * (1.0 + state.pitchDelta);
                state.angularVelocity += (targetOmega - state.angularVelocity) * kMotorLockV4 * kFixedDtV4;
            } else {
                state.angularVelocity -= state.angularVelocity * kSlipDecayV4 * kFixedDtV4;
                if (std::abs(state.angularVelocity) < kCoulombStopV4) {
                    state.angularVelocity = 0.0;
                }
            }
            state.angleRad += state.angularVelocity * kFixedDtV4;
        }
        state.accumulator -= kFixedDtV4;
    }
}

double interpolateSubframeAngleV4(const JogStateV4& state) noexcept {
    return state.angleRad + state.angularVelocity * state.accumulator;
}

} // namespace artss::v4::physics
