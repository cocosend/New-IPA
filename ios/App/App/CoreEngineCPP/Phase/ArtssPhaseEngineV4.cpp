#include "ArtssPhaseEngineV4.hpp"
#include <cmath>

namespace artss::v4::phase {

double PhaseEngineV4::computePhaseError(double beatPosA, double beatPosB) const noexcept {
    if (!std::isfinite(beatPosA) || !std::isfinite(beatPosB)) return 0.0;
    const double fracA = beatPosA - std::floor(beatPosA);
    const double fracB = beatPosB - std::floor(beatPosB);
    double diff = fracA - fracB;
    if (diff > 0.5) diff -= 1.0;
    if (diff < -0.5) diff += 1.0;
    return diff;
}

double PhaseEngineV4::quantizeToGrid(double beatPos, double quantizeBeats) const noexcept {
    if (!std::isfinite(beatPos) || !std::isfinite(quantizeBeats) || quantizeBeats <= 0.0) {
        return beatPos;
    }
    return std::round(beatPos / quantizeBeats) * quantizeBeats;
}

double PhaseEngineV4::computeSyncRate(double followerBpm, double leaderBpm, double phaseError) const noexcept {
    if (!std::isfinite(followerBpm) || !std::isfinite(leaderBpm) || followerBpm <= 1.0) return 1.0;
    const double baseRatio = leaderBpm / followerBpm;
    const double nudge = std::isfinite(phaseError) ? (-phaseError * 0.06) : 0.0;
    return baseRatio + nudge;
}

} // namespace artss::v4::phase
