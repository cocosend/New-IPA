#ifndef ARTSS_PHASE_ENGINE_V4_HPP
#define ARTSS_PHASE_ENGINE_V4_HPP

#include <cstdint>

namespace artss::v4::phase {

struct BeatGridSnapshotV4 {
    double masterBpm{128.0};
    double deckABeatPos{0.0};
    double deckBBeatPos{0.0};
    double phaseErrorNormalized{0.0}; // [-0.5, +0.5]
    double slipTimelineBeats{0.0};
    bool slipModeActive{false};
};

class PhaseEngineV4 {
public:
    double computePhaseError(double beatPosA, double beatPosB) const noexcept;
    double quantizeToGrid(double beatPos, double quantizeBeats) const noexcept;
    double computeSyncRate(double followerBpm, double leaderBpm, double phaseError) const noexcept;
};

} // namespace artss::v4::phase

#endif
