#include <metal_stdlib>
using namespace metal;

// MARK: - Constants & Uniform Contracts

constant float kPi = 3.14159265359f;
constant float kTwoPi = 6.28318530718f;
constant float kMiniDiscTrackPitchNm = 1600.0f;
constant float kAnisoAlphaT = 0.08f;
constant float kAnisoAlphaB = 0.42f;
constant int   kWaveformRingCount = 64;

constant uint kFlagPlaying   = 1u << 0;
constant uint kFlagTouching  = 1u << 1;
constant uint kFlagScratching = 1u << 2;
constant uint kFlagDeckB     = 1u << 3;

// Mirror of Swift `JogFrameUniforms` (strictly 96 bytes, 16-byte aligned).
struct JogFrameUniforms {
    float  platterAngle;
    float  angularVelocity;
    float  edrHeadroom;
    float  audioEnergy;
    float  pitchDelta;
    float  beatPhase;
    float  timeSeconds;
    uint   flags;
    uint   skinFamilyId;
    uint   skinVariantId;
    float2 viewportSize;
    float4 primaryColorP3;
    float4 secondaryColorP3;
    float4 emissiveAccentP3;
};

struct JogFullscreenOut {
    float4 position [[position]];
    float2 uv;      // Y-up [0, 1] for geometry & polar math
    float2 texUv;   // Y-down [0, 1] matching Metal texture2d coordinates
};

// MARK: - Fullscreen Vertex Shader (3 vertices, zero vertex buffer)

vertex JogFullscreenOut jogFullscreenVertex(uint vertexId [[vertex_id]]) {
    float2 clipPos;
    if (vertexId == 0u) {
        clipPos = float2(-1.0f, -1.0f);
    } else if (vertexId == 1u) {
        clipPos = float2(3.0f, -1.0f);
    } else {
        clipPos = float2(-1.0f, 3.0f);
    }

    JogFullscreenOut out;
    out.position = float4(clipPos, 0.0f, 1.0f);
    out.uv = clipPos * 0.5f + 0.5f;
    out.texUv = float2(out.uv.x, 1.0f - out.uv.y);
    return out;
}

// MARK: - Core Geometry, AA & Seamless Noise Helpers

static inline float sqr(float x) {
    return x * x;
}

static inline float2 centeredJogCoords(float2 uv, float2 viewportSize) {
    float2 p = uv * 2.0f - 1.0f;
    float aspect = viewportSize.x / max(viewportSize.y, 1.0f);
    if (aspect > 1.0f) {
        p.x *= aspect;
    } else {
        p.y /= max(aspect, 0.0001f);
    }
    return p;
}

// Analytic anti-aliased inside coverage from signed distance (inside < 0).
static inline half aaCoverage(float sdf) {
    float w = max(fwidth(sdf), 0.0008f);
    return half(1.0f - smoothstep(-w, w, sdf));
}

// Analytic anti-aliased stroke band centered at `target` with half-width `halfW`.
static inline half aaRing(float value, float target, float halfW) {
    float d = abs(value - target) - halfW;
    float w = max(fwidth(value), 0.0008f);
    return half(1.0f - smoothstep(-w, w, d));
}

static inline float sdRoundedBox(float2 p, float2 halfExtents, float radius) {
    float2 q = abs(p) - halfExtents + radius;
    return length(max(q, 0.0f)) + min(max(q.x, q.y), 0.0f) - radius;
}

static inline float sdEquilateralTriangleDown(float2 p, float r) {
    p.y = -p.y;
    const float k = sqrt(3.0f);
    p.x = abs(p.x) - r;
    p.y = p.y + r / k;
    if (p.x + k * p.y > 0.0f) {
        p = float2(p.x - k * p.y, -k * p.x - p.y) * 0.5f;
    }
    p.x -= clamp(p.x, -2.0f * r, 0.0f);
    return -length(p) * sign(p.y);
}

static inline float2 rotate2D(float2 p, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return float2(p.x * c - p.y * s, p.x * s + p.y * c);
}

static inline float hash21(float2 p) {
    p = fract(p * float2(123.34f, 456.21f));
    p += dot(p, p + 45.32f);
    return fract(p.x * p.y);
}

// Seamless periodic micro-scratch noise over polar (r, phiRot) with zero seam at +/- PI.
static inline float seamlessPolarScratchNoise(float r, float phiRot) {
    float2 ringDir = float2(cos(phiRot), sin(phiRot));
    float concentric = sin(r * 420.0f + sin(r * 135.0f) * 1.4f);
    float radialA = sin(ringDir.x * 160.0f + ringDir.y * 160.0f);
    float radialB = cos(ringDir.x * 290.0f - ringDir.y * 230.0f + r * 32.0f);
    float micro = hash21(floor(float2(r * 220.0f, (ringDir.x + 1.5f) * 90.0f + (ringDir.y + 1.5f) * 37.0f))) - 0.5f;
    return concentric * 0.42f + radialA * 0.24f + radialB * 0.18f + micro * 0.36f;
}

// MARK: - 2.1 Anisotropic Brushed Metal BRDF (GGX + Smith + Schlick)

static inline float D_GGX_Aniso(
    float3 N,
    float3 H,
    float3 T,
    float3 B,
    float alphaT,
    float alphaB
) {
    float toH = dot(T, H);
    float boH = dot(B, H);
    float noH = max(dot(N, H), 0.0001f);
    float term = sqr(toH / alphaT) + sqr(boH / alphaB) + sqr(noH);
    return 1.0f / max(kPi * alphaT * alphaB * sqr(term), 1e-5f);
}

static inline float smithAnisoLambda(float3 N, float3 W, float3 T, float3 B, float alphaT, float alphaB) {
    float noW = max(dot(N, W), 0.0005f);
    float toW = dot(T, W);
    float boW = dot(B, W);
    float a2 = (sqr(alphaT * toW) + sqr(alphaB * boW)) / sqr(noW);
    return 0.5f * (-1.0f + sqrt(1.0f + a2));
}

static inline float G_Smith_Aniso(
    float3 N,
    float3 V,
    float3 L,
    float3 T,
    float3 B,
    float alphaT,
    float alphaB
) {
    float lambdaV = smithAnisoLambda(N, V, T, B, alphaT, alphaB);
    float lambdaL = smithAnisoLambda(N, L, T, B, alphaT, alphaB);
    return 1.0f / max(1.0f + lambdaV + lambdaL, 1e-4f);
}

static inline half3 F_Schlick(half cosTheta, half3 F0) {
    half m = saturate(1.0h - cosTheta);
    half m2 = m * m;
    half m5 = m2 * m2 * m;
    return F0 + (half3(1.0h) - F0) * m5;
}

static inline half3 evaluateAnisotropicBrushedMetal(
    float2 p,
    float r,
    float phi,
    float platterAngle,
    float angularVelocity,
    half3 baseTint,
    half3 f0Metal,
    float radialScratchStrength
) {
    float phiRot = phi - platterAngle;
    float3 T = normalize(float3(-sin(phi), cos(phi), 0.0f));
    float3 B = normalize(float3(cos(phi), sin(phi), 0.0f));

    float scratch = seamlessPolarScratchNoise(r, phiRot) * radialScratchStrength;
    float3 N = normalize(float3(0.0f, 0.0f, 1.0f) + T * (scratch * 0.14f) + B * (scratch * 0.24f));
    float3 V = normalize(float3(-p.x * 0.18f, -p.y * 0.18f, 1.0f));

    // Dual studio lights softly shifted by rotation/velocity for authentic specular sweep.
    float lightDrift = clamp(angularVelocity * 0.025f, -0.32f, 0.32f);
    float3 L1 = normalize(float3(cos(0.95f + lightDrift) * 0.72f, sin(0.95f + lightDrift) * 0.72f, 0.85f));
    float3 L2 = normalize(float3(cos(-2.15f - lightDrift * 0.6f) * 0.78f, sin(-2.15f - lightDrift * 0.6f) * 0.78f, 0.72f));

    float3 H1 = normalize(V + L1);
    float3 H2 = normalize(V + L2);

    float ndl1 = max(dot(N, L1), 0.001f);
    float ndl2 = max(dot(N, L2), 0.001f);
    float ndv  = max(dot(N, V), 0.001f);

    float d1 = D_GGX_Aniso(N, H1, T, B, kAnisoAlphaT, kAnisoAlphaB);
    float g1 = G_Smith_Aniso(N, V, L1, T, B, kAnisoAlphaT, kAnisoAlphaB);
    half3 f1 = F_Schlick(half(max(dot(H1, V), 0.0f)), f0Metal);
    half3 spec1 = f1 * half((d1 * g1) / max(4.0f * ndv * ndl1, 0.05f)) * half(ndl1);

    float d2 = D_GGX_Aniso(N, H2, T, B, kAnisoAlphaT, kAnisoAlphaB);
    float g2 = G_Smith_Aniso(N, V, L2, T, B, kAnisoAlphaT, kAnisoAlphaB);
    half3 f2 = F_Schlick(half(max(dot(H2, V), 0.0f)), f0Metal);
    half3 spec2 = f2 * half((d2 * g2) / max(4.0f * ndv * ndl2, 0.05f)) * half(ndl2) * 0.68h;

    half3 diffuse = baseTint * half(0.28f + 0.42f * ndl1 + 0.22f * ndl2);
    half grooveMicro = half(0.94f + 0.06f * sin(r * 360.0f));
    return (diffuse + (spec1 + spec2) * 0.58h) * grooveMicro;
}

// MARK: - 2.2 Multi-Order Optical Diffraction (d = 1600.0 nm, spectral_zucconi6)

static inline float3 bump3y(float3 x, float3 yoffset) {
    return saturate(1.0f - x * x - yoffset);
}

static inline half3 spectral_zucconi6(float wavelengthNm) {
    float x = saturate((wavelengthNm - 400.0f) / 300.0f);
    const float3 c1 = float3(3.54585104f, 2.93225262f, 2.41593945f);
    const float3 x1 = float3(0.69549072f, 0.49228336f, 0.27699880f);
    const float3 y1 = float3(0.02312639f, 0.15225084f, 0.52607955f);
    const float3 c2 = float3(3.90307140f, 3.21182957f, 3.96587128f);
    const float3 x2 = float3(0.11748627f, 0.86755042f, 0.66077860f);
    const float3 y2 = float3(0.84897130f, 0.88445281f, 0.73949448f);
    return half3(bump3y(c1 * (x - x1), y1) + bump3y(c2 * (x - x2), y2));
}

static inline half3 evaluateMiniDiscDiffraction(
    float2 p,
    float phi,
    float platterAngle,
    float angularVelocity,
    int maxOrders
) {
    float3 T = normalize(float3(-sin(phi), cos(phi), 0.0f));
    float3 V = normalize(float3(-p.x * 0.25f, -p.y * 0.25f, 1.0f));

    // Two virtual studio lamps subtly modulated by platter phase and instantaneous angular velocity.
    float sway = sin(platterAngle * 0.5f) * 0.18f + clamp(angularVelocity * 0.03f, -0.35f, 0.35f);
    float3 L1 = normalize(float3(cos(0.75f + sway) * 0.82f, sin(0.75f + sway) * 0.82f, 0.58f));
    float3 L2 = normalize(float3(cos(-2.30f - sway * 0.7f) * 0.80f, sin(-2.30f - sway * 0.7f) * 0.80f, 0.62f));

    float u1 = abs(dot(L1, T) - dot(V, T));
    float u2 = abs(dot(L2, T) - dot(V, T));

    half3 spectrum = half3(0.0h);
    for (int n = 1; n <= 8; n++) {
        if (n > maxOrders) {
            break;
        }
        float orderWeight = 1.0f / (0.65f + 0.35f * float(n));

        float lambda1 = u1 * kMiniDiscTrackPitchNm / float(n);
        if (lambda1 >= 380.0f && lambda1 <= 720.0f) {
            spectrum += spectral_zucconi6(lambda1) * half(orderWeight * 0.62f);
        }

        float lambda2 = u2 * kMiniDiscTrackPitchNm / float(n);
        if (lambda2 >= 380.0f && lambda2 <= 720.0f) {
            spectrum += spectral_zucconi6(lambda2) * half(orderWeight * 0.42f);
        }
    }
    return spectrum;
}

// MARK: - 2.3 Display P3 & Adaptive EDR with Soft ACES/Filmic Shoulder-Rolloff

static inline half3 softShoulderRolloff(half3 x, half ceiling) {
    // Chromaticity-preserving Filmic/ACES shoulder curve so saturated P3 accents stay vivid up to `ceiling`.
    half peak = max(x.r, max(x.g, x.b));
    if (peak <= 0.0001h) {
        return half3(0.0h);
    }
    half safeCeiling = max(ceiling, 1.0h);
    half knee = safeCeiling * 0.78h;
    if (peak <= knee) {
        return x;
    }
    half excess = peak - knee;
    half span = max(safeCeiling - knee, 0.05h);
    half mappedPeak = knee + span * (excess / (excess + span));
    return x * (mappedPeak / peak);
}

static inline half3 applyEDREmissive(half3 baseColor, half3 emissiveColor, half headroom) {
    half clampedHeadroom = clamp(headroom, 1.0h, 2.2h);
    // Keep diffuse base strictly within [0.0, 1.0] linear Display P3; boost ONLY emissive accents.
    half3 calibratedBase = saturate(baseColor);
    half3 boostedEmissive = max(emissiveColor, half3(0.0h)) * clampedHeadroom;
    half3 combined = calibratedBase + boostedEmissive;
    return softShoulderRolloff(combined, clampedHeadroom);
}

// MARK: - Circular Radial Audio Waveform (64 samples, analytic AA)

static inline half evaluateCircularWaveform(
    float phi,
    float r,
    float baseRadius,
    float maxAmplitude,
    constant float* waveformRing
) {
    float normAngle = fract((phi + kPi) / kTwoPi);
    float fIdx = normAngle * float(kWaveformRingCount);
    int i0 = int(floor(fIdx)) % kWaveformRingCount;
    int i1 = (i0 + 1) % kWaveformRingCount;
    float frac = fract(fIdx);

    float s0 = clamp(waveformRing[i0], 0.0f, 1.0f);
    float s1 = clamp(waveformRing[i1], 0.0f, 1.0f);
    float amp = mix(s0, s1, frac) * maxAmplitude;

    // Symmetrical radial envelope around baseRadius with analytic fwidth AA
    float halfThickness = 0.0045f + amp;
    float sdf = abs(r - baseRadius) - halfThickness;
    float w = max(fwidth(r), 0.0012f);
    return half(1.0f - smoothstep(-w, w, sdf));
}

// MARK: - Procedural 2x2 Twill Carbon Fiber (Baked into AutoCluster)

static inline half3 evaluateCarbon2x2(float2 p, float r) {
    float2 cellUv = p * 34.0f;
    float2 cellId = floor(cellUv);
    float2 local  = fract(cellUv);

    // True 2x2 twill weave phase pattern
    int phase = (int(cellId.x) + int(cellId.y)) & 3;
    bool isWarp = (phase < 2);

    float fiber = isWarp ? sin(local.y * kPi) : sin(local.x * kPi);
    float cross = isWarp ? sin(local.x * kPi) : sin(local.y * kPi);
    float micro = pow(max(fiber, 0.0f), 0.55f) * (0.45f + 0.55f * pow(max(cross, 0.0f), 1.6f));

    // Directional clearcoat micro-sheen across carbon fibers
    float sheenAxis = isWarp ? (p.x * 0.7f + p.y * 0.7f) : (-p.x * 0.7f + p.y * 0.7f);
    float specular = pow(saturate(0.55f + 0.45f * cos(sheenAxis * 2.2f)), 4.0f);

    half baseVal = half(0.016f + 0.048f * micro + 0.036f * specular * micro);
    half vignette = half(1.0f - smoothstep(0.84f, 0.94f, r) * 0.35f);
    return half3(baseVal * 0.96h, baseVal * 0.99h, baseVal * 1.06h) * vignette;
}

// ============================================================================
// MARK: - PASS 0: STATIC SKIN BAKER FRAGMENT SHADERS (MTLStorageMode.private)
// ============================================================================

// Bake 0: SilkFlow static outer dark bezel, dense radial ticks, top cue pointer, pure white mask.
fragment half4 jogBakeSilkFlowFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    float phi = atan2(p.y, p.x);

    half outerMask = aaCoverage(r - 0.96f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    // Dark machined outer bezel with subtle directional bevel
    half bevelLight = half(0.5f + 0.5f * sin(phi + 0.8f));
    half3 bezel = mix(half3(0.028h, 0.030h, 0.036h), half3(0.088h, 0.092h, 0.105h), bevelLight * 0.65h);

    // Outer metallic chamfer + inner stepped rim
    bezel += half3(0.22h, 0.23h, 0.26h) * aaRing(r, 0.952f, 0.0055f);
    bezel += half3(0.14h, 0.15h, 0.18h) * aaRing(r, 0.836f, 0.0045f);

    // Dense precision radial ticks around outer bezel (72 minor + 12 major)
    float tickBand = smoothstep(0.845f, 0.852f, r) * (1.0f - smoothstep(0.930f, 0.938f, r));
    float tick72 = abs(fract((phi / kTwoPi) * 72.0f + 0.5f) - 0.5f);
    float tickW = max(fwidth(phi) * 72.0f / kTwoPi, 0.03f);
    half minorTicks = half((1.0f - smoothstep(0.05f, 0.05f + tickW, tick72)) * tickBand);

    float tick12 = abs(fract((phi / kTwoPi) * 12.0f + 0.5f) - 0.5f);
    float tick12W = max(fwidth(phi) * 12.0f / kTwoPi, 0.015f);
    half majorTicks = half((1.0f - smoothstep(0.018f, 0.018f + tick12W, tick12)) * tickBand);

    bezel = mix(bezel, half3(0.32h, 0.34h, 0.38h), minorTicks * 0.55h);
    bezel = mix(bezel, half3(0.72h, 0.75h, 0.80h), majorTicks * 0.85h);

    // Top triangular cue-marker pointing inward at 12 o'clock
    float triSdf = sdEquilateralTriangleDown(p - float2(0.0f, 0.892f), 0.034f);
    half cueTri = aaCoverage(triSdf);
    half3 cueColor = mix(half3(0.96h, 0.97h, 1.0h), half3(u.emissiveAccentP3.rgb), 0.35h);
    bezel = mix(bezel, cueColor, cueTri);

    half3 result = mix(pureWhite, bezel, outerMask);
    return half4(result, 1.0h);
}

// Bake 1: AutoCluster multi-step aluminum bezel, 2x2 twill carbon ring, laser ticks, 0..160 / 1..7 redline scales.
fragment half4 jogBakeAutoClusterFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    float phi = atan2(p.y, p.x);

    half outerMask = aaCoverage(r - 0.965f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    bool isSport = (u.skinVariantId == 1u);
    half3 accent = half3(u.emissiveAccentP3.rgb);

    // 1. Multi-stepped polished / brushed aluminum outer bezel (r in 0.87..0.965)
    float aluLobe = 0.5f + 0.5f * cos(phi * 2.0f - 0.65f);
    float aluMicro = 0.5f + 0.5f * sin(r * 480.0f);
    half3 aluminum = mix(half3(0.34h, 0.36h, 0.39h), half3(0.84h, 0.87h, 0.91h), half(aluLobe * 0.78f + aluMicro * 0.12f));
    // Machined step grooves on bezel
    aluminum *= half(1.0f - 0.45f * float(aaRing(r, 0.930f, 0.004f)));
    aluminum *= half(1.0f - 0.55f * float(aaRing(r, 0.880f, 0.005f)));
    aluminum += half3(0.18h) * aaRing(r, 0.955f, 0.004f);

    // 2. Carbon 2x2 twill ring (r in 0.60..0.875)
    half3 carbon = evaluateCarbon2x2(p, r);
    half bezelTransition = aaCoverage(r - 0.874f);
    half3 surface = mix(aluminum, carbon, bezelTransition);

    // Inner recessed titanium channel boundary
    surface = mix(surface, half3(0.03h, 0.032h, 0.038h), aaCoverage(r - 0.612f));
    surface += half3(0.28h, 0.30h, 0.34h) * aaRing(r, 0.614f, 0.0045f);

    // 3. Gauge arc angular domain: clockwise from bottom-left (~225 deg) to bottom-right (~-45 deg), 270 deg sweep
    // Map angle into [0..1] along clockwise 270-degree dial sweep
    float cwFromTop = atan2(p.x, p.y); // 0 at top, -PI/2 left, +PI/2 right, +/-PI bottom
    float sweepSpan = 1.5f * kPi;      // 270 deg
    float startAngle = -0.75f * kPi;   // -135 deg (bottom-left)
    float normSweep = (cwFromTop - startAngle) / sweepSpan;
    bool inDialArc = (normSweep >= 0.0f && normSweep <= 1.0f);

    if (inDialArc) {
        float scaleInner = 0.685f;
        float scaleOuter = 0.835f;
        float inBand = smoothstep(scaleInner - 0.004f, scaleInner + 0.004f, r) *
                       (1.0f - smoothstep(scaleOuter - 0.004f, scaleOuter + 0.004f, r));

        if (!isSport) {
            // Deck A: autoEcoPro (0..160 speedometer — 8 major ticks x 5 subdivisions = 40 fine laser ticks)
            float majorPos = abs(fract(normSweep * 8.0f + 0.5f) - 0.5f);
            float majorW = max(fwidth(normSweep) * 8.0f, 0.014f);
            half majorTick = half((1.0f - smoothstep(0.022f, 0.022f + majorW, majorPos)) * inBand);

            float minorBand = smoothstep(0.745f, 0.750f, r) * (1.0f - smoothstep(scaleOuter - 0.004f, scaleOuter + 0.004f, r));
            float minorPos = abs(fract(normSweep * 40.0f + 0.5f) - 0.5f);
            float minorW = max(fwidth(normSweep) * 40.0f, 0.025f);
            half minorTick = half((1.0f - smoothstep(0.055f, 0.055f + minorW, minorPos)) * minorBand);

            surface = mix(surface, half3(0.65h, 0.86h, 0.96h), minorTick * 0.60h);
            surface = mix(surface, mix(half3(0.95h, 0.98h, 1.0h), accent, 0.55h), majorTick * 0.92h);
        } else {
            // Deck B: autoSport (1..7 tachometer sectors + high-density crimson redline between 6 and 7)
            float majorPos = abs(fract(normSweep * 7.0f + 0.5f) - 0.5f);
            float majorW = max(fwidth(normSweep) * 7.0f, 0.014f);
            half majorTick = half((1.0f - smoothstep(0.024f, 0.024f + majorW, majorPos)) * inBand);

            float minorBand = smoothstep(0.745f, 0.750f, r) * (1.0f - smoothstep(scaleOuter - 0.004f, scaleOuter + 0.004f, r));
            float minorPos = abs(fract(normSweep * 35.0f + 0.5f) - 0.5f);
            float minorW = max(fwidth(normSweep) * 35.0f, 0.024f);
            half minorTick = half((1.0f - smoothstep(0.055f, 0.055f + minorW, minorPos)) * minorBand);

            bool inRedline = (normSweep >= (5.85f / 7.0f));
            half3 tickHue = inRedline ? half3(1.0h, 0.04h, 0.14h) : half3(0.94h, 0.95h, 0.98h);

            // Solid redline hazard band between 6 and 7
            if (inRedline) {
                float redBand = smoothstep(0.805f, 0.812f, r) * (1.0f - smoothstep(0.842f, 0.848f, r));
                float hatch = 0.5f + 0.5f * sin(normSweep * 180.0f);
                surface = mix(surface, half3(0.95h, 0.04h, 0.14h), half(redBand * (0.65f + 0.35f * hatch)));
            }

            surface = mix(surface, tickHue * 0.72h, minorTick * 0.65h);
            surface = mix(surface, tickHue, majorTick * 0.95h);
        }
    } else {
        // Bottom instrument recess:
        // Deck A (Eco Pro): recessed cyan arc track
        // Deck B (Sport): recessed crimson trapezoid slot
        if (!isSport) {
            float arcMask = smoothstep(0.705f, 0.712f, r) * (1.0f - smoothstep(0.768f, 0.775f, r));
            float angFade = 1.0f - smoothstep(0.50f, 0.64f, abs(p.x));
            surface = mix(surface, half3(0.04h, 0.14h, 0.20h), half(arcMask * angFade * 0.85f));
        } else {
            // Trapezoid recess at bottom center (y in [-0.82..-0.69])
            float trapHalfW = mix(0.24f, 0.17f, saturate((-p.y - 0.68f) / 0.15f));
            float trapSdf = max(abs(p.x) - trapHalfW, abs(p.y + 0.755f) - 0.055f);
            half trapMask = aaCoverage(trapSdf);
            surface = mix(surface, half3(0.28h, 0.02h, 0.05h), trapMask * 0.92h);
            surface += half3(0.85h, 0.06h, 0.16h) * aaRing(trapSdf, 0.0f, 0.004f) * 0.65h;
        }
    }

    half3 result = mix(pureWhite, surface, outerMask);
    return half4(result, 1.0h);
}

// Bake 2: MiniDiscNeon translucent rounded-square polycarbonate cartridge, ribs, corner notches, shutter, window bevels.
fragment half4 jogBakeMiniDiscNeonFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.89f, 0.89f), 0.115f);
    // Authentic MiniDisc top-right chamfered insertion corner notch
    float cornerCut = (p.x + p.y) - 1.56f;
    float cartridgeSdf = max(shellSdf, cornerCut);
    half shellMask = aaCoverage(cartridgeSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 neonPrimary = half3(u.primaryColorP3.rgb);
    half3 neonSecondary = half3(u.secondaryColorP3.rgb);
    half3 neonAccent = half3(u.emissiveAccentP3.rgb);

    // Translucent polycarbonate gradient + edge thickness internal reflection
    float wallRim = smoothstep(-0.11f, -0.006f, cartridgeSdf);
    half3 body = mix(neonSecondary * 0.72h, neonPrimary * 0.94h, half(saturate(0.42f + p.y * 0.32f - p.x * 0.14f)));
    body += neonAccent * half(wallRim * 0.42f);

    // Internal structural ribs (top/bottom horizontal & diagonal corner braces)
    float ribH1 = abs(abs(p.y) - 0.78f) - 0.012f;
    float ribV1 = abs(abs(p.x) - 0.78f) - 0.012f;
    half ribMask = max(aaCoverage(ribH1), aaCoverage(ribV1));
    body = mix(body, neonSecondary * 0.48h, ribMask * 0.48h);

    // Corner locking notches & grip serrations along left edge
    float gripBand = smoothstep(-0.88f, -0.85f, p.x) * (1.0f - smoothstep(-0.79f, -0.76f, p.x)) *
                     step(abs(p.y), 0.34f);
    float gripGrooves = 0.5f + 0.5f * sin(p.y * 150.0f);
    body = mix(body, neonSecondary * 0.32h, half(gripBand * gripGrooves * 0.55f));

    // Disc window circular bevel (64mm inner optical disc bay at r = 0.70)
    body += neonAccent * aaRing(r, 0.705f, 0.008f) * 0.55h;
    body *= half(1.0f - 0.22f * float(aaRing(r, 0.718f, 0.006f)));

    // Right-side translucent-metallic sliding shutter
    float shutterSdf = sdRoundedBox(p - float2(0.59f, 0.0f), float2(0.24f, 0.64f), 0.032f);
    half shutterMask = aaCoverage(shutterSdf);
    float brushedY = 0.5f + 0.5f * sin(p.x * 260.0f);
    half3 shutterCol = mix(half3(0.70h, 0.74h, 0.79h), neonAccent * 0.78h + half3(0.26h), 0.28h);
    shutterCol *= half(0.88f + 0.12f * brushedY + 0.08f * p.y);
    // Shutter lock slot cutout
    float slotSdf = sdRoundedBox(p - float2(0.72f, 0.36f), float2(0.042f, 0.09f), 0.014f);
    shutterCol = mix(shutterCol, neonSecondary * 0.35h, aaCoverage(slotSdf) * 0.85h);

    body = mix(body, shutterCol, shutterMask * 0.90h);
    body += half3(0.95h, 0.97h, 1.0h) * aaRing(shutterSdf, 0.0f, 0.0045f) * 0.45h;

    // Outer crisp acrylic edge highlight
    body += half3(0.96h) * aaRing(cartridgeSdf, -0.008f, 0.005f) * 0.32h;

    half3 result = mix(pureWhite, body, shellMask);
    return half4(result, 1.0h);
}

// Bake 3: MiniDiscObsidian smoked dark body, internal structure, lower-left geometric micro-pattern, left matte black brushed shutter.
fragment half4 jogBakeMiniDiscObsidianFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.89f, 0.89f), 0.115f);
    float cornerCut = (p.x + p.y) - 1.56f;
    float cartridgeSdf = max(shellSdf, cornerCut);
    half shellMask = aaCoverage(cartridgeSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    // Smoked translucent monochrome obsidian body (zero chroma)
    float rim = smoothstep(-0.10f, -0.005f, cartridgeSdf);
    half baseTone = half(0.036f + 0.028f * saturate(0.5f + p.y * 0.35f) + 0.045f * rim);
    half3 body = half3(baseTone, baseTone * 1.01h, baseTone * 1.04h);

    // Internal structural ribs & mechanical bay grooves
    float ribH = abs(abs(p.y) - 0.785f) - 0.011f;
    float ribV = abs(abs(p.x) - 0.785f) - 0.011f;
    half ribs = max(aaCoverage(ribH), aaCoverage(ribV));
    body = mix(body, half3(0.016h, 0.017h, 0.019h), ribs * 0.72h);

    // Matte geometric micro-pattern in lower-left segment (p.x < -0.18, p.y < -0.18)
    float lowerLeftZone = smoothstep(-0.14f, -0.22f, p.x) * smoothstep(-0.14f, -0.22f, p.y) *
                          smoothstep(0.68f, 0.72f, r);
    float2 gridCell = abs(fract(p * 26.0f) - 0.5f);
    float microDiamond = 1.0f - smoothstep(0.18f, 0.26f, gridCell.x + gridCell.y);
    body += half3(0.055h, 0.057h, 0.060h) * half(lowerLeftZone * microDiamond);

    // Circular recessed window bevel
    body += half3(0.16h, 0.165h, 0.175h) * aaRing(r, 0.706f, 0.006f);

    // Matte anodized black brushed metal shutter on the LEFT side
    float shutterSdf = sdRoundedBox(p - float2(-0.59f, 0.0f), float2(0.24f, 0.64f), 0.032f);
    half shutterMask = aaCoverage(shutterSdf);
    float brushLine = 0.5f + 0.5f * sin(p.y * 320.0f + sin(p.x * 40.0f));
    half shutterLum = half(0.022f + 0.024f * brushLine + 0.014f * saturate(0.5f + p.y * 0.5f));
    half3 blackShutter = half3(shutterLum, shutterLum * 1.01h, shutterLum * 1.03h);

    // Precision machined shutter slot
    float slotSdf = sdRoundedBox(p - float2(-0.71f, 0.34f), float2(0.04f, 0.085f), 0.012f);
    blackShutter = mix(blackShutter, half3(0.008h), aaCoverage(slotSdf));

    body = mix(body, blackShutter, shutterMask * 0.96h);
    body += half3(0.20h, 0.21h, 0.22h) * aaRing(shutterSdf, 0.0f, 0.0045f) * 0.55h;
    body += half3(0.18h) * aaRing(cartridgeSdf, -0.007f, 0.0045f) * 0.45h;

    half3 result = mix(pureWhite, body, shellMask);
    return half4(result, 1.0h);
}

// ============================================================================
// MARK: - PASS 1: PER-FRAME DYNAMIC GPU FRAGMENT SHADERS
// ============================================================================

// Family 0: Silk Flow (silkCrimson Deck A / silkUltraviolet Deck B)
fragment half4 jogSilkFlowFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    half outerMask = aaCoverage(r - 0.96f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 baked = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    half innerPlatterMask = aaCoverage(r - 0.832f);

    if (innerPlatterMask <= 0.0005h) {
        return half4(mix(pureWhite, baked, outerMask), 1.0h);
    }

    float phi = atan2(p.y, p.x);
    float2 rotP = rotate2D(p, u.platterAngle);
    float phiRot = atan2(rotP.y, rotP.x);

    half3 primaryP3 = half3(u.primaryColorP3.rgb);
    half3 secondaryP3 = half3(u.secondaryColorP3.rgb);
    half3 hubAccentP3 = half3(u.emissiveAccentP3.rgb);
    half headroom = half(u.edrHeadroom);

    // Multi-layered intersecting Display P3 silk light ribbons rotating synchronously with platterAngle
    float swirlA = sin(phiRot * 3.0f + r * 8.2f - sin(phiRot * 2.0f - r * 4.0f) * 1.15f);
    float swirlB = cos(phiRot * 5.0f - r * 11.4f + sin(r * 6.5f) * 0.9f);
    float swirlC = sin(phiRot * 2.0f + r * 14.0f + u.audioEnergy * 1.6f);

    float ribbon1 = pow(saturate(0.5f + 0.5f * swirlA), 2.2f);
    float ribbon2 = pow(saturate(0.5f + 0.5f * swirlB), 3.0f);
    float crest   = pow(saturate(0.5f + 0.5f * (swirlA * 0.6f + swirlC * 0.4f)), 5.5f);

    // Deep studio silk core with +25..35% P3 chromatic saturation
    half3 silkBase = mix(secondaryP3 * 0.48h, primaryP3, half(ribbon1 * 0.82f + ribbon2 * 0.28f));
    silkBase *= half(0.76f + 0.24f * smoothstep(0.24f, 0.78f, r));

    // Emissive ribbon crests boosted by adaptive EDR
    half3 silkEmissive = primaryP3 * half(crest * (0.48f + 0.22f * u.audioEnergy));

    // Crisp radial white position stripe with EDR glow
    float stripeMask = smoothstep(0.31f, 0.325f, rotP.y) * (1.0f - smoothstep(0.81f, 0.825f, rotP.y));
    float stripeW = max(fwidth(rotP.x), 0.002f);
    half posStripe = half((1.0f - smoothstep(0.014f - stripeW, 0.014f + stripeW, abs(rotP.x))) * stripeMask);
    silkBase = mix(silkBase, half3(0.95h, 0.97h, 1.0h), posStripe);
    silkEmissive += half3(0.75h, 0.82h, 0.95h) * posStripe * 0.75h;

    // Subtle circular audio waveform pulse around inner perimeter
    half waveMask = evaluateCircularWaveform(phi, r, 0.765f, 0.022f + 0.016f * u.audioEnergy, waveformRing);
    silkEmissive += hubAccentP3 * waveMask * 0.32h;

    // Contrasting deck hub (silkCrimson -> bright cyan A; silkUltraviolet -> vivid orange B)
    half hubMask = aaCoverage(r - 0.305f);
    half3 hubBase = mix(half3(0.032h, 0.036h, 0.044h), hubAccentP3 * 0.42h, half(smoothstep(0.18f, 0.305f, r)));
    half hubRim = aaRing(r, 0.298f, 0.012f);
    silkBase = mix(silkBase, hubBase, hubMask);
    silkEmissive = mix(silkEmissive, hubAccentP3 * hubRim * 0.95h, hubMask);

    half3 platterLit = applyEDREmissive(silkBase, silkEmissive, headroom);
    half3 composed = mix(baked, platterLit, innerPlatterMask);
    return half4(mix(pureWhite, composed, outerMask), 1.0h);
}

// Family 1: Auto Cluster (autoEcoPro Deck A / autoSport Deck B)
fragment half4 jogAutoClusterFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    half outerMask = aaCoverage(r - 0.965f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 baked = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    bool isSport = (u.skinVariantId == 1u);
    bool isActiveMotion = ((u.flags & (kFlagPlaying | kFlagScratching | kFlagTouching)) != 0u);
    float phi = atan2(p.y, p.x);

    half3 accentP3 = half3(u.emissiveAccentP3.rgb);
    half headroom = half(u.edrHeadroom);

    half3 baseCol = baked;
    half3 emissiveCol = half3(0.0h);

    // 1. Central radially-brushed titanium / steel platter on anisotropic GGX (r < 0.608)
    half platterMask = aaCoverage(r - 0.608f);
    if (platterMask > 0.0005h) {
        half3 titaniumTint = isSport ? half3(0.24h, 0.24h, 0.26h) : half3(0.26h, 0.29h, 0.33h);
        half3 f0Titanium   = half3(0.62h, 0.65h, 0.70h);
        half3 metalDisc = evaluateAnisotropicBrushedMetal(
            p, r, phi, u.platterAngle, u.angularVelocity, titaniumTint, f0Titanium, 0.85f
        );

        // autoSport adds subtle 1-2 order optical diffraction sheen over brushed steel
        if (isSport) {
            half3 subtleRainbow = evaluateMiniDiscDiffraction(p, phi, u.platterAngle, u.angularVelocity, 2);
            metalDisc += subtleRainbow * 0.20h;
            emissiveCol += subtleRainbow * 0.14h * platterMask;
        }

        // Dark central telemetry display bay for ultra-crisp vector overlay
        half centerBay = aaCoverage(r - 0.34f);
        half3 centerFace = half3(0.024h, 0.028h, 0.034h);
        metalDisc = mix(metalDisc, centerFace, centerBay);

        // Glowing center perimeter ring (strong crimson rim on autoSport, crisp cyan on autoEcoPro)
        half centerRim = aaRing(r, 0.342f, isSport ? 0.011f : 0.008f);
        emissiveCol += accentP3 * centerRim * (isSport ? 0.95h : 0.65h);

        // Live circular radial audio waveform around r = 0.485
        half waveCov = evaluateCircularWaveform(phi, r, 0.485f, 0.048f + 0.025f * u.audioEnergy, waveformRing);
        half3 waveHue = isSport
            ? mix(half3(1.0h, 0.06h, 0.18h), half3(1.0h, 0.38h, 0.08h), half(u.audioEnergy))
            : mix(half3(0.0h, 0.74h, 1.0h), half3(0.22h, 0.96h, 1.0h), half(u.audioEnergy));
        metalDisc = mix(metalDisc, waveHue * 0.65h, waveCov * 0.65h);
        emissiveCol += waveHue * waveCov * 0.72h * platterMask;

        baseCol = mix(baseCol, metalDisc, platterMask);
    }

    // 2. Dynamic bottom arc (autoEcoPro) or glowing crimson trapezoid (autoSport)
    if (!isSport) {
        // Segmented cyan progress arc along bottom (r in 0.71..0.77, y < -0.45)
        float arcBand = smoothstep(0.708f, 0.715f, r) * (1.0f - smoothstep(0.764f, 0.771f, r));
        float arcNorm = saturate((p.x + 0.56f) / 1.12f);
        float progress = saturate(0.5f + u.pitchDelta * 4.5f + sin(u.platterAngle) * 0.12f + u.audioEnergy * 0.25f);
        float segGap = smoothstep(0.06f, 0.12f, abs(fract(arcNorm * 14.0f) - 0.5f));
        float activeArc = step(p.y, -0.42f) * step(arcNorm, progress) * segGap * arcBand;
        emissiveCol += accentP3 * half(activeArc * 0.95f);
    } else {
        float trapHalfW = mix(0.23f, 0.16f, saturate((-p.y - 0.68f) / 0.15f));
        float trapSdf = max(abs(p.x) - trapHalfW, abs(p.y + 0.755f) - 0.048f);
        half trapFill = aaCoverage(trapSdf);
        half livePulse = isActiveMotion ? half(0.75f + 0.35f * u.audioEnergy) : 0.42h;
        emissiveCol += half3(1.0h, 0.05h, 0.16h) * trapFill * livePulse;
    }

    // 3. Laser Needle (EDR): rotates with platterAngle / pitchDelta / angularVelocity
    float needleAngle = u.platterAngle + u.pitchDelta * 3.2f + clamp(u.angularVelocity * 0.04f, -0.4f, 0.4f);
    float2 needleP = rotate2D(p, needleAngle);
    float needleLenMask = smoothstep(0.35f, 0.37f, needleP.y) * (1.0f - smoothstep(0.845f, 0.865f, needleP.y));
    float taperHalfW = mix(0.017f, 0.0055f, saturate((needleP.y - 0.35f) / 0.50f));
    float needleW = max(fwidth(needleP.x), 0.0015f);
    half needleCore = half((1.0f - smoothstep(taperHalfW - needleW, taperHalfW + needleW, abs(needleP.x))) * needleLenMask);
    half needleHalo = half((1.0f - smoothstep(taperHalfW * 2.8f, taperHalfW * 5.2f, abs(needleP.x))) * needleLenMask);

    baseCol = mix(baseCol, half3(1.0h, 0.98h, 0.98h), needleCore * 0.85h);
    emissiveCol += accentP3 * (needleCore * 1.15h + needleHalo * 0.38h);

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, outerMask), 1.0h);
}

// Family 2: MiniDisc Neon Prism (7 Display P3 colors + 8-order spectral_zucconi6 d=1600nm diffraction)
fragment half4 jogMiniDiscNeonFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.89f, 0.89f), 0.115f);
    float cartridgeSdf = max(shellSdf, (p.x + p.y) - 1.56f);
    half shellMask = aaCoverage(cartridgeSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 bakedShell = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    half3 neonPrimary = half3(u.primaryColorP3.rgb);
    half3 neonAccent = half3(u.emissiveAccentP3.rgb);
    half headroom = half(u.edrHeadroom);

    // Inner 64mm optical disc proportion inside cartridge (r <= 0.695)
    half discMask = aaCoverage(r - 0.695f);
    // Keep right-side sliding shutter opaque in front of the optical disc
    float shutterSdf = sdRoundedBox(p - float2(0.59f, 0.0f), float2(0.24f, 0.64f), 0.032f);
    half visibleDiscMask = discMask * (1.0h - aaCoverage(shutterSdf) * 0.86h);

    half3 baseCol = bakedShell;
    half3 emissiveCol = half3(0.0h);

    if (visibleDiscMask > 0.0005h) {
        float phi = atan2(p.y, p.x);
        float2 rotP = rotate2D(p, u.platterAngle);

        // Anisotropic optical polycarbonate substrate
        half3 opticalMetal = evaluateAnisotropicBrushedMetal(
            p, r, phi, u.platterAngle, u.angularVelocity,
            half3(0.28h, 0.30h, 0.34h),
            half3(0.76h, 0.78h, 0.82h),
            0.55f
        );

        // Full 8-order optical diffraction (d = 1600.0 nm, spectral_zucconi6)
        half3 rawDiffraction = evaluateMiniDiscDiffraction(p, phi, u.platterAngle, u.angularVelocity, 8);
        // Filter rainbow dispersion through the translucent Display P3 cartridge color
        half3 tintedFilter = mix(half3(0.58h), neonPrimary * 1.15h + neonAccent * 0.35h, 0.68h);
        half3 filteredRainbow = rawDiffraction * tintedFilter;

        // Data zone tracks (r in 0.24..0.67)
        float dataZone = smoothstep(0.22f, 0.25f, r) * (1.0f - smoothstep(0.66f, 0.69f, r));
        half3 discColor = opticalMetal * mix(half3(0.72h), neonPrimary, 0.36h) + filteredRainbow * half(dataZone * 0.55f);

        // Subtle circular audio energy ring inside translucent housing
        half waveCov = evaluateCircularWaveform(phi, r, 0.61f, 0.020f + 0.015f * u.audioEnergy, waveformRing);

        // Rotating optical disc position index
        float idxBand = smoothstep(0.26f, 0.28f, rotP.y) * (1.0f - smoothstep(0.64f, 0.66f, rotP.y));
        float idxW = max(fwidth(rotP.x), 0.002f);
        half idxMask = half((1.0f - smoothstep(0.012f - idxW, 0.012f + idxW, abs(rotP.x))) * idxBand);

        // Precision metallic GGX center clamp hub (r <= 0.225)
        half hubMask = aaCoverage(r - 0.225f);
        half3 hubSteel = evaluateAnisotropicBrushedMetal(
            p, r, phi, u.platterAngle, u.angularVelocity,
            half3(0.52h, 0.54h, 0.58h),
            half3(0.88h, 0.90h, 0.92h),
            0.40f
        );
        hubSteel = mix(hubSteel, half3(0.14h, 0.15h, 0.17h), aaCoverage(r - 0.085f));
        discColor = mix(discColor, hubSteel, hubMask);

        // Blend inner optical disc under translucent acrylic shell tint
        baseCol = mix(baseCol, mix(bakedShell, discColor, 0.84h), visibleDiscMask);
        emissiveCol += (filteredRainbow * half(dataZone * 0.72f) + neonAccent * (waveCov * 0.45h + idxMask * 0.85h)) * visibleDiscMask;
    }

    // Translucent neon acrylic edge glow
    half acrylicEdge = aaRing(cartridgeSdf, -0.014f, 0.012f);
    emissiveCol += neonAccent * acrylicEdge * 0.35h;

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, shellMask), 1.0h);
}

// Family 3: MiniDisc Obsidian Mono (pure monochrome anisotropic GGX brushed steel, zero rainbow)
fragment half4 jogMiniDiscObsidianFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.89f, 0.89f), 0.115f);
    float cartridgeSdf = max(shellSdf, (p.x + p.y) - 1.56f);
    half shellMask = aaCoverage(cartridgeSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 bakedShell = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    half headroom = half(min(u.edrHeadroom, 1.55f));

    half discMask = aaCoverage(r - 0.695f);
    // Keep left-side matte black brushed shutter opaque in front of the steel platter
    float shutterSdf = sdRoundedBox(p - float2(-0.59f, 0.0f), float2(0.24f, 0.64f), 0.032f);
    half visibleDiscMask = discMask * (1.0h - aaCoverage(shutterSdf) * 0.94h);

    half3 baseCol = bakedShell;
    half3 emissiveCol = half3(0.0h);

    if (visibleDiscMask > 0.0005h) {
        float phi = atan2(p.y, p.x);
        float2 rotP = rotate2D(p, u.platterAngle);

        // Strictly monochrome high-contrast radially brushed steel (pure anisotropic GGX, zero rainbow)
        half3 steel = evaluateAnisotropicBrushedMetal(
            p, r, phi, u.platterAngle, u.angularVelocity,
            half3(0.14h, 0.145h, 0.152h),
            half3(0.84h, 0.85h, 0.87h),
            1.05f
        );

        // Deep black-silver anisotropic twin light lobes rotating smoothly
        float lobe = pow(abs(cos(phi - u.platterAngle * 0.25f + 0.55f)), 4.0f);
        half lobeVal = half(0.45f + 0.85f * lobe);
        steel *= lobeVal;

        // Subtle monochrome circular audio wave ring
        half waveCov = evaluateCircularWaveform(phi, r, 0.61f, 0.018f + 0.014f * u.audioEnergy, waveformRing);

        // High-contrast white-silver cue index bar
        float idxBand = smoothstep(0.26f, 0.28f, rotP.y) * (1.0f - smoothstep(0.65f, 0.67f, rotP.y));
        float idxW = max(fwidth(rotP.x), 0.002f);
        half idxMask = half((1.0f - smoothstep(0.012f - idxW, 0.012f + idxW, abs(rotP.x))) * idxBand);

        // Matte gunmetal center hub
        half hubMask = aaCoverage(r - 0.225f);
        half3 matteHub = mix(half3(0.055h, 0.058h, 0.062h), half3(0.18h, 0.185h, 0.195h), half(smoothstep(0.14f, 0.225f, r)));
        matteHub = mix(matteHub, half3(0.025h), aaCoverage(r - 0.085f));
        steel = mix(steel, matteHub, hubMask);

        baseCol = mix(baseCol, steel, visibleDiscMask);
        emissiveCol += half3(0.86h, 0.88h, 0.92h) * (idxMask * 0.72h + waveCov * 0.28h) * visibleDiscMask;
    }

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, shellMask), 1.0h);
}
