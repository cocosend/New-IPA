#include <metal_stdlib>
using namespace metal;

// MARK: - Constants & Uniform Contracts

constant float kPi = 3.14159265359f;
constant float kTwoPi = 6.28318530718f;
constant float kMiniDiscTrackPitchNm = 1600.0f;
constant float kAnisoAlphaT = 0.08f;
constant float kAnisoAlphaB = 0.42f;
constant float kObsidianAlphaT = 0.065f;
constant float kObsidianAlphaB = 0.44f;
constant int   kWaveformRingCount = 64;

constant uint kFlagPlaying             = 1u << 0;
constant uint kFlagTouching            = 1u << 1;
constant uint kFlagScratching          = 1u << 2;
constant uint kFlagDeckB               = 1u << 3;
constant uint kJogFlagHasCustomCover      = 1u << 5;
constant uint kJogFlagCoverTintEnabled    = 1u << 6;
constant uint kJogFlagDarkObsidianSurface = 1u << 7;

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

static inline half3 jogExteriorColor(constant JogFrameUniforms& u) {
    const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);
    const bool isDark = (u.flags & kJogFlagDarkObsidianSurface) != 0u;
    // Linear Display P3 for sRGB #0A0A0C (10/255 / 12.92 ≈ 0.00303, 12/255 EOTF ≈ 0.00368)
    return isDark ? half3(0.0030h, 0.0030h, 0.0037h) : pureWhite;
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

static inline float valueNoise2D(float2 p) {
    float2 i = floor(p);
    float2 f = fract(p);
    float2 u = f * f * (3.0f - 2.0f * f);
    float a = hash21(i);
    float b = hash21(i + float2(1.0f, 0.0f));
    float c = hash21(i + float2(0.0f, 1.0f));
    float d = hash21(i + float2(1.0f, 1.0f));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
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

// Procedural etched frosted-glass crystal noise (100% pure MSL, zero UIVisualEffectView).
static inline float evaluateProceduralFrostEtch(float2 p) {
    float2 q = p * 18.0f;
    float n1 = valueNoise2D(q);
    float n2 = valueNoise2D(q * 2.15f + float2(n1 * 1.4f, -n1 * 1.1f));
    float n3 = valueNoise2D(q * 4.7f + float2(-n2 * 1.2f, n1 * 1.6f));
    // Fine botanical / crystal etch ridges resembling laser-etched polycarbonate frost
    float vein = 1.0f - abs(sin((p.x * 24.0f + n1 * 2.8f) + cos(p.y * 19.0f - n2 * 2.2f)));
    float grain = valueNoise2D(p * 115.0f);
    return saturate(n1 * 0.32f + n2 * 0.28f + n3 * 0.18f + pow(vein, 3.0f) * 0.24f + grain * 0.14f);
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

static inline half3 evaluateAnisotropicBrushedMetalParams(
    float2 p,
    float r,
    float phi,
    float platterAngle,
    float angularVelocity,
    half3 baseTint,
    half3 f0Metal,
    float radialScratchStrength,
    float alphaT,
    float alphaB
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

    float d1 = D_GGX_Aniso(N, H1, T, B, alphaT, alphaB);
    float g1 = G_Smith_Aniso(N, V, L1, T, B, alphaT, alphaB);
    half3 f1 = F_Schlick(half(max(dot(H1, V), 0.0f)), f0Metal);
    half3 spec1 = f1 * half((d1 * g1) / max(4.0f * ndv * ndl1, 0.05f)) * half(ndl1);

    float d2 = D_GGX_Aniso(N, H2, T, B, alphaT, alphaB);
    float g2 = G_Smith_Aniso(N, V, L2, T, B, alphaT, alphaB);
    half3 f2 = F_Schlick(half(max(dot(H2, V), 0.0f)), f0Metal);
    half3 spec2 = f2 * half((d2 * g2) / max(4.0f * ndv * ndl2, 0.05f)) * half(ndl2) * 0.68h;

    half3 diffuse = baseTint * half(0.28f + 0.42f * ndl1 + 0.22f * ndl2);
    half grooveMicro = half(0.94f + 0.06f * sin(r * 360.0f));
    return (diffuse + (spec1 + spec2) * 0.58h) * grooveMicro;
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
    return evaluateAnisotropicBrushedMetalParams(
        p, r, phi, platterAngle, angularVelocity,
        baseTint, f0Metal, radialScratchStrength,
        kAnisoAlphaT, kAnisoAlphaB
    );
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
            spectrum += spectral_zucconi6(lambda1) * half(orderWeight * 0.64f);
        }

        float lambda2 = u2 * kMiniDiscTrackPitchNm / float(n);
        if (lambda2 >= 380.0f && lambda2 <= 720.0f) {
            spectrum += spectral_zucconi6(lambda2) * half(orderWeight * 0.44f);
        }
    }
    return spectrum;
}

// MARK: - 2.3 Display P3 & Adaptive EDR with Soft ACES/Filmic Shoulder-Rolloff

static inline half3 softShoulderRolloff(half3 x, half ceiling) {
    // Chromaticity-preserving ACES/Filmic shoulder curve keeping Display P3 hues vivid up to `ceiling`.
    half peak = max(x.r, max(x.g, x.b));
    if (peak <= 0.0001h) {
        return half3(0.0h);
    }
    half safeCeiling = max(ceiling, 1.0h);
    half knee = safeCeiling * 0.76h;
    if (peak <= knee) {
        return x;
    }
    half excess = peak - knee;
    half span = max(safeCeiling - knee, 0.05h);
    half norm = excess / span;
    // Smooth rational ACES-style toe-to-shoulder asymptote approaching `safeCeiling` without hue skew.
    half compressed = (norm * (1.0h + 0.35h * norm)) / (1.0h + norm * (1.0h + 0.35h * norm));
    half mappedPeak = knee + span * compressed;
    return x * (mappedPeak / peak);
}

static inline half3 applyEDREmissive(half3 baseColor, half3 emissiveColor, half headroom) {
    half clampedHeadroom = clamp(headroom, 1.0h, 2.2h);
    // Keep diffuse base strictly within [0.0, 1.0] linear Display P3; scale ONLY emissive accents by headroom.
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

    float halfThickness = 0.0045f + amp;
    float sdf = abs(r - baseRadius) - halfThickness;
    float w = max(fwidth(r), 0.0012f);
    return half(1.0f - smoothstep(-w, w, sdf));
}

// MARK: - 2.4 Custom Deck Cover Sampler (1:1 Platter Rotation, Stationary Glass Glare, Edge Vignette)

static inline half3 sampleRotatedDeckCover(
    float2 p,
    float apertureRadius,
    float platterAngle,
    texture2d<half, access::sample> coverTex,
    sampler samp,
    half3 deckAccentP3,
    bool tintEnabled
) {
    float safeAperture = max(apertureRadius, 0.001f);
    // Rotate p by -platterAngle in texture space so cover spins strictly 1:1 clockwise with the platter & needle.
    float negAngle = -platterAngle;
    float c = cos(negAngle);
    float s = sin(negAngle);
    float2 rotP = float2(p.x * c + p.y * s, -p.x * s + p.y * c);

    // Upright UV mapping: rotP.y = +aperture -> v = 0 (top of photo), rotP.y = -aperture -> v = 1 (bottom of photo).
    float2 coverUv = float2(
        0.5f + rotP.x / (2.0f * safeAperture),
        0.5f - rotP.y / (2.0f * safeAperture)
    );
    half3 coverCol = coverTex.sample(samp, saturate(coverUv)).rgb;

    // Optional soft ~14% glass tint in deck accent color
    if (tintEnabled) {
        half3 tinted = coverCol * mix(half3(0.86h), deckAccentP3 * 1.15h + half3(0.10h), 0.28h) + deckAccentP3 * 0.14h;
        coverCol = saturate(tinted);
    }

    // Smooth rim vignette (0.85..1.0 of apertureRadius) so artwork recesses naturally beneath the bezel
    float rNorm = length(p) / safeAperture;
    half vignette = half(1.0f - smoothstep(0.85f, 1.0f, rNorm) * 0.42f);
    coverCol *= vignette;

    // Stationary diagonal studio glass specular reflection (does NOT rotate with the platter)
    float diag = (p.x * 0.68f + p.y * 0.73f) / safeAperture;
    float glassBand = exp(-sqr((diag - 0.34f) * 3.4f)) * 0.16f + exp(-sqr((diag + 0.52f) * 4.8f)) * 0.06f;
    float fresnelRim = smoothstep(0.60f, 0.98f, rNorm) * 0.07f;
    coverCol += half3(glassBand + fresnelRim);

    return saturate(coverCol);
}

// MARK: - Procedural 2x2 Twill Carbon Fiber with Micro-Normals (SilverCarbon)

static inline half3 evaluateCarbon2x2(float2 p, float r) {
    float2 cellUv = p * 36.0f;
    float2 cellId = floor(cellUv);
    float2 local  = fract(cellUv);

    // Authentic 2x2 twill weave phase pattern
    int phase = (int(cellId.x) + int(cellId.y)) & 3;
    bool isWarp = (phase < 2);

    float fiber = isWarp ? sin(local.y * kPi) : sin(local.x * kPi);
    float cross = isWarp ? sin(local.x * kPi) : sin(local.y * kPi);
    float micro = pow(max(fiber, 0.0f), 0.55f) * (0.45f + 0.55f * pow(max(cross, 0.0f), 1.55f));

    // Procedural fiber micro-normal perturbation for crisp clearcoat directional sheen
    float slope = isWarp ? cos(local.y * kPi) : cos(local.x * kPi);
    float3 fiberN = normalize(isWarp
        ? float3(0.18f * cos(local.x * kPi), 0.42f * slope, 1.0f)
        : float3(0.42f * slope, 0.18f * cos(local.y * kPi), 1.0f));
    float3 keyLight = normalize(float3(0.55f, 0.65f, 0.90f));
    float3 fillLight = normalize(float3(-0.62f, -0.45f, 0.78f));
    float specKey = pow(max(dot(fiberN, keyLight), 0.0f), 10.0f);
    float specFill = pow(max(dot(fiberN, fillLight), 0.0f), 8.0f);

    half baseVal = half(0.015f + 0.044f * micro + 0.046f * specKey * micro + 0.022f * specFill * micro);
    half vignette = half(1.0f - smoothstep(0.86f, 0.93f, r) * 0.28f);
    return half3(baseVal * 0.96h, baseVal * 0.99h, baseVal * 1.05h) * vignette;
}

// MARK: - MiniDisc Collector 8-Edition Shutter Palette Lookup

static inline half3 collectorShutterColor(uint editionId) {
    switch (editionId) {
        case 0u: return half3(0.84h, 0.87h, 0.91h); // Crystal Frost
        case 1u: return half3(0.86h, 0.68h, 0.30h); // Gold Pro
        case 2u: return half3(0.16h, 0.30h, 0.58h); // Deep Cobalt
        case 3u: return half3(0.72h, 0.66h, 0.84h); // Ultraviolet 74
        case 4u: return half3(0.68h, 0.84h, 0.86h); // Cyber Cyan
        case 5u: return half3(0.22h, 0.58h, 0.32h); // Acid Emerald
        case 6u: return half3(0.88h, 0.84h, 0.80h); // Solar Tangerine
        default: return half3(0.54h, 0.14h, 0.18h); // Ruby Crimson
    }
}

// Shared recessed corner micro-screw helper for 72x68 MiniDisc cartridges
static inline half evaluateCornerScrews(float2 p, float2 cornerOffset, thread half& outCrossSlot) {
    float2 q = abs(p) - cornerOffset;
    float d = length(q);
    half head = aaCoverage(d - 0.042f);
    float slotA = max(abs(q.x) - 0.024f, abs(q.y) - 0.0055f);
    float slotB = max(abs(q.x) - 0.0055f, abs(q.y) - 0.024f);
    outCrossSlot = aaCoverage(min(slotA, slotB)) * head;
    return head;
}

// ============================================================================
// MARK: - PASS 0: STATIC SKIN BAKER FRAGMENT SHADERS (MTLStorageMode.private)
// ============================================================================

// Bake 0: SilverCarbon Hardware — multi-step aluminum outer rim, 2x2 carbon ring (0.70R..0.92R),
// Display P3 neon channel, pure club phase scale (60 ticks A / 56 crimson ticks B), top Cue 0° triangle,
// clean circular aperture (r <= 0.69R), zero automotive markings.
fragment half4 jogSilverCarbonBakeFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    float phi = atan2(p.y, p.x);

    half outerMask = aaCoverage(r - 0.965f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    bool isCrimsonDeck = (u.skinVariantId == 1u);
    half3 accent = half3(u.emissiveAccentP3.rgb);

    // 1. Multi-stepped machined & polished aluminum outer rim (r in 0.916..0.965)
    float aluLobe = 0.5f + 0.5f * cos(phi * 2.0f - 0.72f);
    float aluMicro = 0.5f + 0.5f * sin(r * 520.0f);
    half3 aluminum = mix(
        half3(0.42h, 0.44h, 0.48h),
        half3(0.90h, 0.92h, 0.95h),
        half(aluLobe * 0.76f + aluMicro * 0.14f)
    );
    aluminum *= half(1.0f - 0.48f * float(aaRing(r, 0.946f, 0.0038f)));
    aluminum *= half(1.0f - 0.58f * float(aaRing(r, 0.922f, 0.0042f)));
    aluminum += half3(0.16h) * aaRing(r, 0.958f, 0.0035f);

    // 2. 2x2 Twill Carbon Fiber Ring (0.70R..0.92R) with procedural micro-normals
    half3 carbon = evaluateCarbon2x2(p, r);
    half rimTransition = aaCoverage(r - 0.918f);
    half3 surface = mix(aluminum, carbon, rimTransition);

    // Subtle recessed neon perimeter groove along r = 0.904
    half neonGroove = aaRing(r, 0.904f, 0.0055f);
    surface = mix(surface, accent * 0.55h + half3(0.06h), neonGroove * 0.78h);

    // 3. Club DJ Phase Scale (360° perimeter inside carbon ring — zero speedometer numbers)
    float cwFromTop = atan2(p.x, p.y); // 0 at 12 o'clock
    float normAngle = fract(cwFromTop / kTwoPi);
    float tickBand = smoothstep(0.735f, 0.742f, r) * (1.0f - smoothstep(0.870f, 0.878f, r));
    float minorBand = smoothstep(0.775f, 0.782f, r) * (1.0f - smoothstep(0.865f, 0.872f, r));

    if (!isCrimsonDeck) {
        // Deck A (Ice-Cyan): 60 precision club phase ticks (major every 5th tick)
        float minorPos = abs(fract(normAngle * 60.0f + 0.5f) - 0.5f);
        float minorW = max(fwidth(normAngle) * 60.0f, 0.028f);
        half minorTick = half((1.0f - smoothstep(0.055f, 0.055f + minorW, minorPos)) * minorBand);

        float majorPos = abs(fract(normAngle * 12.0f + 0.5f) - 0.5f);
        float majorW = max(fwidth(normAngle) * 12.0f, 0.015f);
        half majorTick = half((1.0f - smoothstep(0.022f, 0.022f + majorW, majorPos)) * tickBand);

        surface = mix(surface, half3(0.62h, 0.74h, 0.84h), minorTick * 0.62h);
        surface = mix(surface, mix(half3(0.95h, 0.98h, 1.0h), accent, 0.52h), majorTick * 0.94h);
    } else {
        // Deck B (Vivid Crimson): 56 segmented crimson ticks (major every 7th tick)
        float minorPos = abs(fract(normAngle * 56.0f + 0.5f) - 0.5f);
        float minorW = max(fwidth(normAngle) * 56.0f, 0.028f);
        half minorTick = half((1.0f - smoothstep(0.060f, 0.060f + minorW, minorPos)) * minorBand);

        float majorPos = abs(fract(normAngle * 8.0f + 0.5f) - 0.5f);
        float majorW = max(fwidth(normAngle) * 8.0f, 0.014f);
        half majorTick = half((1.0f - smoothstep(0.022f, 0.022f + majorW, majorPos)) * tickBand);

        // Fine concentric segment break inside Deck B ticks
        float segCut = 1.0f - float(aaRing(r, 0.822f, 0.0055f)) * 0.65f;
        surface = mix(surface, half3(0.84h, 0.14h, 0.24h), minorTick * half(0.68f * segCut));
        surface = mix(surface, mix(half3(1.0h, 0.94h, 0.95h), accent, 0.62h), majorTick * 0.96h);
    }

    // 4. Top Cue 0° precision inward triangle at 12 o'clock
    float triSdf = sdEquilateralTriangleDown(p - float2(0.0f, 0.868f), 0.036f);
    half cueTri = aaCoverage(triSdf);
    surface = mix(surface, mix(half3(0.98h, 0.99h, 1.0h), accent, 0.45h), cueTri);

    // 5. Clean circular inner aperture (r <= 0.695) with machined titanium step
    surface = mix(surface, half3(0.032h, 0.036h, 0.042h), aaCoverage(r - 0.698f));
    surface += half3(0.36h, 0.38h, 0.42h) * aaRing(r, 0.700f, 0.0055f);
    surface *= half(1.0f - 0.35f * float(aaRing(r, 0.712f, 0.0040f)));

    half3 result = mix(pureWhite, surface, outerMask);
    return half4(result, 1.0h);
}

// Bake 1: SilkFlow static outer dark bezel, dense radial ticks, top cue pointer, pure white mask.
fragment half4 jogSilkFlowBakeFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    float phi = atan2(p.y, p.x);

    half outerMask = aaCoverage(r - 0.96f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half bevelLight = half(0.5f + 0.5f * sin(phi + 0.8f));
    half3 bezel = mix(half3(0.026h, 0.028h, 0.034h), half3(0.092h, 0.096h, 0.112h), bevelLight * 0.68h);

    bezel += half3(0.24h, 0.25h, 0.28h) * aaRing(r, 0.952f, 0.0055f);
    bezel += half3(0.16h, 0.17h, 0.20h) * aaRing(r, 0.836f, 0.0045f);

    float tickBand = smoothstep(0.845f, 0.852f, r) * (1.0f - smoothstep(0.930f, 0.938f, r));
    float tick72 = abs(fract((phi / kTwoPi) * 72.0f + 0.5f) - 0.5f);
    float tickW = max(fwidth(phi) * 72.0f / kTwoPi, 0.03f);
    half minorTicks = half((1.0f - smoothstep(0.05f, 0.05f + tickW, tick72)) * tickBand);

    float tick12 = abs(fract((phi / kTwoPi) * 12.0f + 0.5f) - 0.5f);
    float tick12W = max(fwidth(phi) * 12.0f / kTwoPi, 0.015f);
    half majorTicks = half((1.0f - smoothstep(0.018f, 0.018f + tick12W, tick12)) * tickBand);

    bezel = mix(bezel, half3(0.34h, 0.36h, 0.42h), minorTicks * 0.58h);
    bezel = mix(bezel, half3(0.78h, 0.82h, 0.88h), majorTicks * 0.88h);

    float triSdf = sdEquilateralTriangleDown(p - float2(0.0f, 0.892f), 0.034f);
    half cueTri = aaCoverage(triSdf);
    half3 cueColor = mix(half3(0.96h, 0.98h, 1.0h), half3(u.emissiveAccentP3.rgb), 0.45h);
    bezel = mix(bezel, cueColor, cueTri);

    half3 result = mix(pureWhite, bezel, outerMask);
    return half4(result, 1.0h);
}

// Bake 2: MiniDiscCollector — collector 72x68 smoked tinted polycarbonate cartridge matching
// the 9 collector MiniDisc reference designs: 4 corner micro-screws, alignment holes,
// right-edge recessed brand bay, upper-left & lower-left frosted etched acrylic windows,
// and left-side vertical-brushed dark metallic shutter.
fragment half4 jogMiniDiscCollectorBakeFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    // Authentic 72x68 rounded-square collector MiniDisc chassis
    float shellSdf = sdRoundedBox(p, float2(0.90f, 0.85f), 0.084f);
    half shellMask = aaCoverage(shellSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 shellColor = half3(u.primaryColorP3.rgb);
    half  shellOpacity = half(clamp(u.primaryColorP3.w, 0.25f, 0.85f));
    half3 discTint = half3(u.secondaryColorP3.rgb);
    half3 accentP3 = half3(u.emissiveAccentP3.rgb);
    half3 shutterTint = collectorShutterColor(u.skinVariantId);

    // Smoked translucent tinted polycarbonate body & internal specular wall refraction
    float wallRim = smoothstep(-0.098f, -0.005f, shellSdf);
    float bodyGrad = saturate(0.45f + p.y * 0.25f - p.x * 0.12f);
    half3 smokedBase = shellColor * mix(0.14h, 0.26h, 1.0h - shellOpacity) + half3(0.022h);
    half3 litShell = mix(smokedBase, shellColor * 0.56h + half3(0.032h), half(bodyGrad));
    // Crystal Frost (edition 0) lifts base clarity for icy clear-acrylic look
    if (u.skinVariantId == 0u) {
        litShell = mix(litShell, half3(0.84h, 0.90h, 0.96h), 0.42h);
    }
    litShell += mix(shellColor, accentP3, 0.55h) * half(wallRim * 0.34f);

    // Internal polycarbonate stiffening ribs & molded track cavity walls
    float ribH = abs(abs(p.y) - 0.745f) - 0.011f;
    float ribV = abs(abs(p.x) - 0.785f) - 0.011f;
    float innerWall = abs(abs(p.y) - 0.695f) - 0.006f;
    half ribs = max(max(aaCoverage(ribH), aaCoverage(ribV)), aaCoverage(innerWall) * 0.55h);
    litShell = mix(litShell, smokedBase * 0.60h, ribs * 0.68h);

    // Right-edge recessed rectangular molded brand bay
    float rightBaySdf = sdRoundedBox(p - float2(0.815f, 0.14f), float2(0.032f, 0.145f), 0.010f);
    litShell = mix(litShell, smokedBase * 0.48h, aaCoverage(rightBaySdf) * 0.80h);
    litShell += mix(half3(0.24h), accentP3, 0.30h) * aaRing(rightBaySdf, 0.0f, 0.0038f);

    // 4 realistic recessed corner micro-screws & mechanical alignment sockets
    half screwSlot = 0.0h;
    half screwHead = evaluateCornerScrews(p, float2(0.775f, 0.725f), screwSlot);
    litShell = mix(litShell, smokedBase * 0.45h + half3(0.11h), screwHead * 0.82h);
    litShell = mix(litShell, smokedBase * 0.18h, screwSlot * 0.90h);
    // Secondary upper-left & lower-left alignment holes
    float holeTop = length(p - float2(-0.62f, 0.735f)) - 0.046f;
    float holeBot = length(p - float2(-0.62f, -0.735f)) - 0.042f;
    litShell = mix(litShell, half3(0.008h), max(aaCoverage(holeTop), aaCoverage(holeBot)) * 0.90h);

    // Circular 64mm disc window bevel
    litShell += mix(half3(0.88h), accentP3, 0.48h) * aaRing(r, 0.702f, 0.0065f) * 0.56h;
    litShell = mix(litShell, smokedBase * 0.35h, aaCoverage(r - 0.696f));

    // Upper-left & lower-left frosted etched-glass polycarbonate windows (100% pure MSL)
    float upperFrostSdf = sdRoundedBox(p - float2(-0.72f, 0.485f), float2(0.145f, 0.215f), 0.026f);
    float lowerFrostSdf = sdRoundedBox(p - float2(-0.525f, -0.52f), float2(0.34f, 0.27f), 0.030f);
    half frostMask = max(aaCoverage(upperFrostSdf), aaCoverage(lowerFrostSdf));
    float frostTex = evaluateProceduralFrostEtch(p);
    half3 frostTint = mix(half3(0.14h, 0.15h, 0.17h), discTint * 0.38h + half3(0.10h), 0.55h);
    half3 frostCol = frostTint * half(0.75f + 0.95f * frostTex);
    litShell = mix(litShell, frostCol, frostMask * 0.76h);
    litShell += mix(half3(0.36h), accentP3, 0.35h) * max(aaRing(upperFrostSdf, 0.0f, 0.0042f), aaRing(lowerFrostSdf, 0.0f, 0.0042f));

    // Left-side vertical-brushed dark anodized metal shutter plate (matching collector references)
    float shutterSdf = sdRoundedBox(p - float2(-0.535f, 0.0f), float2(0.355f, 0.235f), 0.028f);
    half shutterMask = aaCoverage(shutterSdf);
    float vertBrush = 0.5f + 0.5f * sin(p.x * 460.0f + sin(p.y * 28.0f) * 0.35f);
    float shutterSheen = 0.5f + 0.5f * cos((p.x + 0.53f) * 4.2f);
    half3 darkAnodized = mix(half3(0.032h, 0.034h, 0.038h), shutterTint * 0.16h + half3(0.024h), 0.45h);
    half3 shutterCol = darkAnodized * half(0.72f + 0.65f * vertBrush + 0.42f * shutterSheen);
    litShell = mix(litShell, shutterCol, shutterMask * 0.97h);
    // Razor-thin metallic chamfer border around the left shutter
    litShell += mix(half3(0.42h), shutterTint, 0.32h) * aaRing(shutterSdf, 0.0f, 0.0042f);

    // Crisp outer beveled acrylic edge highlight
    litShell += mix(half3(0.86h), accentP3, 0.30h) * aaRing(shellSdf, -0.006f, 0.0046f) * 0.36h;

    half3 result = mix(pureWhite, litShell, shellMask);
    return half4(result, 1.0h);
}

// Bake 3: MiniDiscObsidian — Reference #2 precision smoky-black 72x68 cartridge, 4 corner screws,
// left vertical-brushed matte-black metal shutter, upper-left & lower-left frosted etched glass windows,
// strictly neutral monochrome (zero chroma).
fragment half4 jogMiniDiscObsidianBakeFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.90f, 0.85f), 0.084f);
    half shellMask = aaCoverage(shellSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    // Smoked translucent monochrome obsidian body (strictly r == g == b)
    float rim = smoothstep(-0.095f, -0.005f, shellSdf);
    float bodyGrad = saturate(0.45f + p.y * 0.25f - p.x * 0.12f);
    half bodyLum = half(0.032f + 0.026f * bodyGrad + 0.048f * rim);

    // Internal molded dark ribs & mechanical housing pockets
    float ribH = abs(abs(p.y) - 0.745f) - 0.011f;
    float ribV = abs(abs(p.x) - 0.785f) - 0.011f;
    half ribs = max(aaCoverage(ribH), aaCoverage(ribV));
    bodyLum = mix(bodyLum, 0.014h, ribs * 0.75h);

    // Right-edge recessed rectangular molded brand bay (matching Reference #2)
    float rightBaySdf = sdRoundedBox(p - float2(0.815f, 0.14f), float2(0.032f, 0.145f), 0.010f);
    bodyLum = mix(bodyLum, 0.016h, aaCoverage(rightBaySdf) * 0.80h);
    bodyLum += 0.11h * aaRing(rightBaySdf, 0.0f, 0.0038f);

    // 4 realistic recessed corner screws & mechanical alignment sockets
    half screwSlot = 0.0h;
    half screwHead = evaluateCornerScrews(p, float2(0.775f, 0.725f), screwSlot);
    bodyLum = mix(bodyLum, 0.088h, screwHead * 0.85h);
    bodyLum = mix(bodyLum, 0.012h, screwSlot * 0.92h);
    // Secondary upper-left & lower-left alignment holes
    float holeTop = length(p - float2(-0.62f, 0.735f)) - 0.046f;
    float holeBot = length(p - float2(-0.62f, -0.735f)) - 0.042f;
    bodyLum = mix(bodyLum, 0.008h, max(aaCoverage(holeTop), aaCoverage(holeBot)) * 0.92h);

    // Circular recessed disc well chamfer
    bodyLum += 0.18h * aaRing(r, 0.702f, 0.006f);
    bodyLum = mix(bodyLum, 0.012h, aaCoverage(r - 0.696f));

    // Upper-left & lower-left frosted / etched-glass polycarbonate windows (100% pure MSL)
    float upperFrostSdf = sdRoundedBox(p - float2(-0.72f, 0.485f), float2(0.145f, 0.215f), 0.026f);
    float lowerFrostSdf = sdRoundedBox(p - float2(-0.525f, -0.52f), float2(0.34f, 0.27f), 0.030f);
    half frostMask = max(aaCoverage(upperFrostSdf), aaCoverage(lowerFrostSdf));
    float frostTex = evaluateProceduralFrostEtch(p);
    half frostLum = half(0.11f + 0.16f * frostTex);
    bodyLum = mix(bodyLum, frostLum, frostMask * 0.78h);
    bodyLum += 0.30h * max(aaRing(upperFrostSdf, 0.0f, 0.0042f), aaRing(lowerFrostSdf, 0.0f, 0.0042f));

    // Left-side vertical-brushed matte-black anodized metal shutter (mid-left, matching Reference #2)
    float shutterSdf = sdRoundedBox(p - float2(-0.535f, 0.0f), float2(0.355f, 0.235f), 0.028f);
    half shutterMask = aaCoverage(shutterSdf);
    float vertBrush = 0.5f + 0.5f * sin(p.x * 460.0f + sin(p.y * 28.0f) * 0.35f);
    float shutterSheen = 0.5f + 0.5f * cos((p.x + 0.53f) * 4.2f);
    half shutterLum = half(0.020f + 0.028f * vertBrush + 0.022f * shutterSheen);
    bodyLum = mix(bodyLum, shutterLum, shutterMask * 0.98h);
    // Razor-thin silver-gray anodized chamfer border around the left shutter
    bodyLum += 0.36h * aaRing(shutterSdf, 0.0f, 0.0042f);

    // Outer precision molded edge highlight
    bodyLum += 0.18h * aaRing(shellSdf, -0.006f, 0.0045f);

    half3 monoBody = half3(bodyLum, bodyLum, bodyLum);
    half3 result = mix(pureWhite, monoBody, shellMask);
    return half4(result, 1.0h);
}

// ============================================================================
// MARK: - PASS 1: PER-FRAME DYNAMIC GPU FRAGMENT SHADERS
// ============================================================================

// Family 0: Silver Carbon Hardware (Deck A Ice-Cyan / Deck B Vivid Crimson)
fragment half4 jogSilverCarbonFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    texture2d<half, access::sample> coverTexture [[texture(1)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    half outerMask = aaCoverage(r - 0.965f);
    if (outerMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 baked = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    bool isCrimson = (u.skinVariantId == 1u);
    bool hasCover = ((u.flags & kJogFlagHasCustomCover) != 0u);
    bool tintCover = ((u.flags & kJogFlagCoverTintEnabled) != 0u);
    float phi = atan2(p.y, p.x);

    half3 accentP3 = half3(u.emissiveAccentP3.rgb);
    half3 silverTint = half3(u.secondaryColorP3.rgb);
    half headroom = half(u.edrHeadroom);

    half3 baseCol = baked;
    half3 emissiveCol = half3(0.0h);

    // 1. Live neon phase arc sweeping along outer carbon bezel channel (r = 0.904)
    float cwFromTop = atan2(p.x, p.y);
    float phaseAngle = fract((cwFromTop - u.platterAngle) / kTwoPi);
    float arcLength = clamp(0.18f + 0.24f * u.audioEnergy + 0.12f * abs(u.pitchDelta) * 8.0f, 0.14f, 0.62f);
    float arcFade = smoothstep(arcLength, 0.0f, phaseAngle) * step(phaseAngle, arcLength);
    half outerPhaseRing = aaRing(r, 0.904f, 0.0075f);
    emissiveCol += accentP3 * outerPhaseRing * half(0.32f + 0.95f * arcFade);

    // 2. Central platter aperture (r <= 0.692): custom rotated cover OR radially brushed silver GGX
    half platterMask = aaCoverage(r - 0.692f);
    if (platterMask > 0.0005h) {
        half3 platterSurface;
        if (hasCover) {
            platterSurface = sampleRotatedDeckCover(
                p, 0.692f, u.platterAngle, coverTexture, linearSampler, accentP3, tintCover
            );
            // Subtle concentric vinyl microgroove glint over protective cover glass
            float coverGrooves = 0.965f + 0.035f * sin(r * 440.0f);
            platterSurface *= half(coverGrooves);
        } else {
            half3 f0Silver = half3(0.86h, 0.88h, 0.92h);
            platterSurface = evaluateAnisotropicBrushedMetalParams(
                p, r, phi, u.platterAngle, u.angularVelocity,
                silverTint * 0.44h,
                f0Silver,
                0.92f,
                kAnisoAlphaT,
                kAnisoAlphaB
            );
            float vinylGrooves = 0.90f + 0.10f * sin(r * 440.0f + sin(r * 110.0f) * 0.6f);
            platterSurface *= half(vinylGrooves);
        }

        // Live 64-bin circular audio waveform orbiting above platter / cover (r = 0.560)
        half waveCov = evaluateCircularWaveform(phi, r, 0.560f, 0.044f + 0.026f * u.audioEnergy, waveformRing);
        half3 waveHue = isCrimson
            ? mix(half3(1.0h, 0.04h, 0.16h), half3(1.0h, 0.26h, 0.10h), half(u.audioEnergy))
            : mix(half3(0.00h, 0.78h, 1.0h), half3(0.24h, 0.96h, 1.0h), half(u.audioEnergy));
        platterSurface = mix(platterSurface, waveHue * 0.65h, waveCov * (hasCover ? 0.42h : 0.68h));
        emissiveCol += waveHue * waveCov * (hasCover ? 0.58h : 0.78h) * platterMask;

        // Precision machined dark-anodized metal center hub (r <= 0.285) strictly ON TOP of cover
        half hubMask = aaCoverage(r - 0.285f);
        float hubBrush = 0.5f + 0.5f * sin(r * 340.0f);
        half3 hubMetal = mix(
            half3(0.026h, 0.028h, 0.034h),
            half3(0.082h, 0.088h, 0.102h),
            half(smoothstep(0.12f, 0.285f, r) * (0.75f + 0.25f * hubBrush))
        );
        platterSurface = mix(platterSurface, hubMetal, hubMask);

        half hubNeonRing = aaRing(r, 0.284f, 0.0085f);
        platterSurface = mix(platterSurface, accentP3 * 0.75h, hubNeonRing);
        emissiveCol += accentP3 * hubNeonRing * 0.92h * platterMask;

        baseCol = mix(baseCol, platterSurface, platterMask);
    }

    // 3. Rotating laser playhead needle (crisp white core + Cyan/Crimson EDR bloom)
    float2 needleP = rotate2D(p, u.platterAngle);
    float needleLenMask = smoothstep(0.292f, 0.308f, needleP.y) * (1.0f - smoothstep(0.858f, 0.874f, needleP.y));
    float taperHalfW = mix(0.015f, 0.0055f, saturate((needleP.y - 0.292f) / 0.57f));
    float needleW = max(fwidth(needleP.x), 0.0014f);
    half needleCore = half((1.0f - smoothstep(taperHalfW - needleW, taperHalfW + needleW, abs(needleP.x))) * needleLenMask);
    half needleHalo = half((1.0f - smoothstep(taperHalfW * 2.4f, taperHalfW * 5.2f, abs(needleP.x))) * needleLenMask);

    baseCol = mix(baseCol, half3(1.0h, 1.0h, 1.0h), needleCore * 0.92h);
    emissiveCol += (half3(0.85h, 0.92h, 1.0h) * needleCore * 0.72h + accentP3 * (needleCore * 0.95h + needleHalo * 0.44h));

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, outerMask), 1.0h);
}

// Family 1: Silk Flow (silkCrimson Deck A / silkUltraviolet Deck B — +30% P3 chromaticity & EDR boost)
fragment half4 jogSilkFlowFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    texture2d<half, access::sample> coverTexture [[texture(1)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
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

    bool hasCover = ((u.flags & kJogFlagHasCustomCover) != 0u);
    bool tintCover = ((u.flags & kJogFlagCoverTintEnabled) != 0u);
    float phi = atan2(p.y, p.x);
    float2 rotP = rotate2D(p, u.platterAngle);
    float phiRot = atan2(rotP.y, rotP.x);

    half3 primaryP3 = half3(u.primaryColorP3.rgb);
    half3 secondaryP3 = half3(u.secondaryColorP3.rgb);
    half3 hubAccentP3 = half3(u.emissiveAccentP3.rgb);
    half headroom = half(u.edrHeadroom);

    half3 silkBase;
    half3 silkEmissive;

    if (hasCover) {
        silkBase = sampleRotatedDeckCover(
            p, 0.832f, u.platterAngle, coverTexture, linearSampler, primaryP3, tintCover
        );
        silkEmissive = half3(0.0h);
    } else {
        // Multi-layered intersecting Display P3 silk ribbons rotating synchronously with platterAngle
        float swirlA = sin(phiRot * 3.0f + r * 8.2f - sin(phiRot * 2.0f - r * 4.0f) * 1.15f);
        float swirlB = cos(phiRot * 5.0f - r * 11.4f + sin(r * 6.5f) * 0.9f);
        float swirlC = sin(phiRot * 2.0f + r * 14.0f + u.audioEnergy * 1.6f);

        float ribbon1 = pow(saturate(0.5f + 0.5f * swirlA), 1.9f);
        float ribbon2 = pow(saturate(0.5f + 0.5f * swirlB), 2.7f);
        float crest   = pow(saturate(0.5f + 0.5f * (swirlA * 0.6f + swirlC * 0.4f)), 4.2f);

        silkBase = saturate(mix(secondaryP3 * 0.40h, primaryP3 * 1.18h, half(ribbon1 * 0.88f + ribbon2 * 0.32f)));
        silkBase *= half(0.78f + 0.22f * smoothstep(0.24f, 0.78f, r));
        silkEmissive = primaryP3 * half(crest * (0.76f + 0.32f * u.audioEnergy));
    }

    // Crisp radial white position needle stripe with boosted EDR aura (strictly ON TOP of cover)
    float stripeMask = smoothstep(0.31f, 0.325f, rotP.y) * (1.0f - smoothstep(0.81f, 0.825f, rotP.y));
    float stripeW = max(fwidth(rotP.x), 0.002f);
    half posStripe = half((1.0f - smoothstep(0.014f - stripeW, 0.014f + stripeW, abs(rotP.x))) * stripeMask);
    silkBase = mix(silkBase, half3(0.98h, 0.99h, 1.0h), posStripe);
    silkEmissive += half3(0.90h, 0.94h, 1.0h) * posStripe * 0.95h;

    half waveMask = evaluateCircularWaveform(phi, r, 0.765f, 0.024f + 0.018f * u.audioEnergy, waveformRing);
    silkEmissive += hubAccentP3 * waveMask * 0.48h;

    half hubMask = aaCoverage(r - 0.305f);
    half3 hubBase = mix(half3(0.028h, 0.032h, 0.040h), hubAccentP3 * 0.50h, half(smoothstep(0.18f, 0.305f, r)));
    half hubRim = aaRing(r, 0.298f, 0.012f);
    silkBase = mix(silkBase, hubBase, hubMask);
    silkEmissive = mix(silkEmissive, hubAccentP3 * hubRim * 1.15h, hubMask);

    half3 platterLit = applyEDREmissive(silkBase, silkEmissive, headroom);
    half3 composed = mix(baked, platterLit, innerPlatterMask);
    return half4(mix(pureWhite, composed, outerMask), 1.0h);
}

// Family 2: MiniDisc Collector Prism (8 curated editions + 8-order spectral_zucconi6 d=1600nm diffraction)
fragment half4 jogMiniDiscCollectorFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    texture2d<half, access::sample> coverTexture [[texture(1)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.90f, 0.85f), 0.084f);
    half shellMask = aaCoverage(shellSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 bakedShell = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    half3 shellColor = half3(u.primaryColorP3.rgb);
    half  shellOpacity = half(clamp(u.primaryColorP3.w, 0.25f, 0.85f));
    half3 discTint = half3(u.secondaryColorP3.rgb);
    half3 accentP3 = half3(u.emissiveAccentP3.rgb);
    half headroom = half(u.edrHeadroom);
    bool hasCover = ((u.flags & kJogFlagHasCustomCover) != 0u);
    bool tintCover = ((u.flags & kJogFlagCoverTintEnabled) != 0u);

    // Left vertical-brushed dark anodized shutter occludes the spinning disc behind it
    float shutterSdf = sdRoundedBox(p - float2(-0.535f, 0.0f), float2(0.355f, 0.235f), 0.028f);
    half shutterOcc = aaCoverage(shutterSdf);

    // Upper-left & lower-left frosted etched-glass windows transmit softened colorful disc glare
    float upperFrostSdf = sdRoundedBox(p - float2(-0.72f, 0.485f), float2(0.145f, 0.215f), 0.026f);
    float lowerFrostSdf = sdRoundedBox(p - float2(-0.525f, -0.52f), float2(0.34f, 0.27f), 0.030f);
    half frostWindowMask = max(aaCoverage(upperFrostSdf), aaCoverage(lowerFrostSdf)) * (1.0h - shutterOcc);

    // 64mm inner optical disc bay inside 72x68 cartridge (r <= 0.692)
    half discMask = aaCoverage(r - 0.692f);
    half visibleDiscMask = discMask * (1.0h - shutterOcc);

    half3 baseCol = bakedShell;
    half3 emissiveCol = half3(0.0h);

    if (visibleDiscMask > 0.0005h) {
        float phi = atan2(p.y, p.x);
        float2 rotP = rotate2D(p, u.platterAngle);

        // Full 8-order optical diffraction (d = 1600.0 nm, spectral_zucconi6, 2 lights)
        half3 rawDiffraction = evaluateMiniDiscDiffraction(p, phi, u.platterAngle, u.angularVelocity, 8);
        half3 filterColor = mix(half3(0.72h), discTint * 1.15h + accentP3 * 0.28h, mix(0.48h, 0.82h, shellOpacity));
        half3 filteredRainbow = rawDiffraction * filterColor;
        float dataZone = smoothstep(0.22f, 0.25f, r) * (1.0f - smoothstep(0.655f, 0.685f, r));

        half3 discColor;
        half rainbowEmissiveGain;
        if (hasCover) {
            // Custom cover seated inside 64mm disc under subtle translucent prismatic diffraction sheen (~20%)
            half3 coverArt = sampleRotatedDeckCover(
                p, 0.692f, u.platterAngle, coverTexture, linearSampler, accentP3, tintCover
            );
            discColor = saturate(coverArt + filteredRainbow * half(dataZone * 0.20f));
            rainbowEmissiveGain = 0.24h;
        } else {
            half3 opticalMetal = evaluateAnisotropicBrushedMetal(
                p, r, phi, u.platterAngle, u.angularVelocity,
                mix(half3(0.24h, 0.26h, 0.30h), discTint * 0.56h, 0.62h),
                mix(half3(0.82h, 0.84h, 0.88h), discTint, 0.42h),
                0.56f
            );
            // Collector MiniDisc radial butterfly specular lobes matching physical Sony/Axia/TDK/Maxell reference discs
            float lobePhase = phi - u.platterAngle * 0.24f + 0.66f;
            float butterflyLobe = pow(abs(sin(lobePhase * 2.0f)), 2.1f);
            float concentricGroove = 0.90f + 0.10f * sin(r * 490.0f);
            half3 butterflyTint = discTint * half(0.32f * butterflyLobe * concentricGroove * dataZone);
            discColor = saturate(opticalMetal * mix(half3(0.76h), discTint, 0.46h) + butterflyTint + filteredRainbow * half(dataZone * 0.68f));
            rainbowEmissiveGain = 0.90h;
        }

        // Subtle circular audio energy ring inside translucent cartridge
        half waveCov = evaluateCircularWaveform(phi, r, 0.605f, 0.018f + 0.015f * u.audioEnergy, waveformRing);

        // Rotating optical disc position index bar
        float idxBand = smoothstep(0.36f, 0.38f, rotP.y) * (1.0f - smoothstep(0.645f, 0.665f, rotP.y));
        float idxW = max(fwidth(rotP.x), 0.002f);
        half idxMask = half((1.0f - smoothstep(0.012f - idxW, 0.012f + idxW, abs(rotP.x))) * idxBand);

        // Deep dark magnetic clamping moat around hub (r in 0.225..0.345) matching collector references
        half moatMask = aaCoverage(r - 0.345f) * (1.0h - aaCoverage(r - 0.225f));
        half moatRing = aaRing(r, 0.345f, 0.008f);
        discColor = mix(discColor, half3(0.022h), moatMask * 0.94h);
        discColor += mix(half3(0.32h), discTint, 0.40h) * moatRing;

        // Precision metallic GGX center clamping hub (r <= 0.225) strictly ON TOP of cover
        half hubMask = aaCoverage(r - 0.225f);
        half3 hubSteel = evaluateAnisotropicBrushedMetal(
            p, r, phi, u.platterAngle, u.angularVelocity,
            half3(0.56h, 0.58h, 0.62h),
            half3(0.90h, 0.92h, 0.94h),
            0.38f
        );
        hubSteel = mix(hubSteel, half3(0.14h, 0.15h, 0.17h), aaCoverage(r - 0.085f));
        discColor = mix(discColor, hubSteel, hubMask);

        // Frosted-glass glare scattering where spinning disc / cover passes under etched glass windows
        if (frostWindowMask > 0.001h) {
            float frostEtch = evaluateProceduralFrostEtch(p);
            half3 frostedTint = mix(half3(0.16h), discTint * 0.42h + half3(0.12h), 0.55h);
            half3 diffused = mix(discColor * 0.64h + frostedTint * 0.25h, frostedTint * half(0.75f + 1.15f * frostEtch), 0.50h);
            discColor = mix(discColor, diffused, frostWindowMask * 0.84h);
        }

        // Optical transparency blend under translucent shell
        half discReveal = hasCover ? 0.94h : mix(0.92h, 0.78h, shellOpacity);
        baseCol = mix(baseCol, mix(bakedShell * 0.78h + shellColor * 0.12h, discColor, discReveal), visibleDiscMask);
        emissiveCol += (filteredRainbow * half(dataZone) * rainbowEmissiveGain + accentP3 * (waveCov * 0.42h + idxMask * 0.85h))
            * visibleDiscMask * (1.0h - frostWindowMask * 0.68h);
    }

    // Translucent collector acrylic edge internal glow
    half acrylicEdge = aaRing(shellSdf, -0.013f, 0.011f);
    emissiveCol += accentP3 * acrylicEdge * 0.36h;

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, shellMask), 1.0h);
}

// Family 3: MiniDisc Obsidian Mono — Reference #2 precision monochrome mirror-brushed steel
// (anisotropic GGX alphaT=0.065, alphaB=0.44, strictly 0 rainbow chroma, dramatic butterfly lobes,
// frosted-glass glare scatter through upper/lower-left etched windows, milled matte aluminum hub).
fragment half4 jogMiniDiscObsidianFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half, access::sample> staticSkinTexture [[texture(0)]],
    texture2d<half, access::sample> coverTexture [[texture(1)]],
    sampler linearSampler [[sampler(0)]]
) {
    const half3 pureWhite = jogExteriorColor(u);
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);

    float shellSdf = sdRoundedBox(p, float2(0.90f, 0.85f), 0.084f);
    half shellMask = aaCoverage(shellSdf);
    if (shellMask <= 0.0005h) {
        return half4(pureWhite, 1.0h);
    }

    half3 bakedShell = staticSkinTexture.sample(linearSampler, in.texUv).rgb;
    half bakedMono = (bakedShell.r + bakedShell.g + bakedShell.b) * half(1.0f / 3.0f);
    half headroom = half(min(u.edrHeadroom, 1.45f));
    bool hasCover = ((u.flags & kJogFlagHasCustomCover) != 0u);
    bool tintCover = ((u.flags & kJogFlagCoverTintEnabled) != 0u);

    // Left matte-black brushed metal shutter completely occludes the spinning disc behind it
    float shutterSdf = sdRoundedBox(p - float2(-0.535f, 0.0f), float2(0.355f, 0.235f), 0.028f);
    half shutterOcc = aaCoverage(shutterSdf);

    // Upper-left & lower-left frosted etched-glass windows transmit softened disc glare
    float upperFrostSdf = sdRoundedBox(p - float2(-0.72f, 0.485f), float2(0.145f, 0.215f), 0.026f);
    float lowerFrostSdf = sdRoundedBox(p - float2(-0.525f, -0.52f), float2(0.34f, 0.27f), 0.030f);
    half frostWindowMask = max(aaCoverage(upperFrostSdf), aaCoverage(lowerFrostSdf)) * (1.0h - shutterOcc);

    half discMask = aaCoverage(r - 0.692f);
    half visibleDiscMask = discMask * (1.0h - shutterOcc);

    half3 baseCol = half3(bakedMono, bakedMono, bakedMono);
    half3 emissiveCol = half3(0.0h);

    if (visibleDiscMask > 0.0005h) {
        float phi = atan2(p.y, p.x);
        float2 rotP = rotate2D(p, u.platterAngle);

        half3 discColor;
        if (hasCover) {
            // Custom cover seated inside disc beneath smoky cartridge, etched frost windows, shutter & hub
            half3 deckTint = ((u.flags & kFlagDeckB) != 0u)
                ? half3(1.0h, 0.08h, 0.20h)
                : half3(0.04h, 0.80h, 1.0h);
            discColor = sampleRotatedDeckCover(
                p, 0.692f, u.platterAngle, coverTexture, linearSampler, deckTint, tintCover
            );
            discColor += half3(0.24h) * aaRing(r, 0.685f, 0.007f);
        } else {
            // Ultra-high-contrast monochrome mirror-brushed steel (alphaT=0.065, alphaB=0.44, strictly 0 chroma)
            half3 rawSteel = evaluateAnisotropicBrushedMetalParams(
                p, r, phi, u.platterAngle, u.angularVelocity,
                half3(0.18h, 0.18h, 0.18h),
                half3(0.92h, 0.92h, 0.92h),
                1.15f,
                kObsidianAlphaT,
                kObsidianAlphaB
            );
            half steelLum = (rawSteel.r + rawSteel.g + rawSteel.b) * half(1.0f / 3.0f);

            float lobePhase = phi - u.platterAngle * 0.22f + 0.68f;
            float primaryBow = pow(abs(sin(lobePhase * 2.0f)), 2.2f);
            float secondarySheen = pow(abs(cos(lobePhase * 2.0f - 0.35f)), 6.0f);
            float concentricLathe = 0.88f + 0.12f * sin(r * 520.0f) * (0.6f + 0.4f * sin(phi * 2.0f));
            half butterfly = half((0.06f + 1.18f * primaryBow + 0.32f * secondarySheen) * concentricLathe);
            steelLum = saturate(steelLum * butterfly + half(0.28f * primaryBow * smoothstep(0.34f, 0.68f, r)));
            steelLum += 0.28h * aaRing(r, 0.685f, 0.007f);
            discColor = half3(steelLum, steelLum, steelLum);
        }

        // Deep obsidian black magnetic clamping moat around hub (r in 0.225..0.345)
        half moatMask = aaCoverage(r - 0.345f) * (1.0h - aaCoverage(r - 0.225f));
        half moatRing = aaRing(r, 0.345f, 0.008f);
        discColor = mix(discColor, half3(0.022h), moatMask * 0.96h);
        discColor += half3(0.34h) * moatRing;

        // Milled matte aluminum center hub (r <= 0.225) strictly ON TOP of cover
        half hubMask = aaCoverage(r - 0.225f);
        float hubGrain = valueNoise2D(rotP * 68.0f);
        half hubLum = half(0.46f + 0.26f * smoothstep(0.06f, 0.22f, r) + 0.12f * (hubGrain - 0.5f));
        hubLum += 0.18h * aaRing(r, 0.212f, 0.009f);
        hubLum = mix(hubLum, 0.020h, aaCoverage(r - 0.052f));
        discColor = mix(discColor, half3(hubLum), hubMask);

        // Subtle monochrome circular audio wave pulse & fine silver index notch
        half waveCov = evaluateCircularWaveform(phi, r, 0.620f, 0.014f + 0.012f * u.audioEnergy, waveformRing);
        float idxBand = smoothstep(0.36f, 0.38f, rotP.y) * (1.0f - smoothstep(0.66f, 0.68f, rotP.y));
        float idxW = max(fwidth(rotP.x), 0.0018f);
        half idxMask = half((1.0f - smoothstep(0.010f - idxW, 0.010f + idxW, abs(rotP.x))) * idxBand);

        // Frosted-glass glare scattering where spinning disc / cover passes under etched glass windows
        if (frostWindowMask > 0.001h) {
            float frostEtch = evaluateProceduralFrostEtch(p);
            half3 diffused = mix(discColor * 0.62h + half3(0.12h), half3(half(0.18f + 0.44f * frostEtch)), 0.52h);
            discColor = mix(discColor, diffused, frostWindowMask * 0.86h);
        }

        baseCol = mix(baseCol, discColor, visibleDiscMask);
        half emVal = (idxMask * 0.52h + waveCov * 0.22h) * visibleDiscMask * (1.0h - frostWindowMask * 0.7h);
        emissiveCol += half3(emVal, emVal, emVal);
    }

    half3 lit = applyEDREmissive(baseCol, emissiveCol, headroom);
    return half4(mix(pureWhite, lit, shellMask), 1.0h);
}

// ==============================================================================
// ARTSS DJ v4.0.0 — 14-Skin PBR Studio Vinyl, MiniDisc & Custom Cover Shaders
// ==============================================================================

static inline half3 v4VinylPalettePrimary(uint variantId) {
    switch (variantId) {
        case 0u:  return half3(0.032h, 0.034h, 0.040h); // 01 Classic Obsidian Vinyl
        case 1u:  return half3(0.950h, 0.955h, 0.965h); // 02 Pure White Studio Platter
        case 2u:  return half3(0.045h, 0.620h, 0.880h); // 03 Transparent Neon Ice Vinyl
        case 3u:  return half3(0.940h, 0.945h, 0.960h); // 04 Cyber Paint Splatter Vinyl
        case 4u:  return half3(0.540h, 0.570h, 0.620h); // 05 Brushed Titanium Silver Carbon
        case 5u:  return half3(0.075h, 0.082h, 0.095h); // 06 Forged Obsidian Carbon
        case 6u:  return half3(0.320h, 0.240h, 0.780h); // 07 Holographic Prismatic MiniDisc
        case 7u:  return half3(0.760h, 0.580h, 0.180h); // 08 Matte 24K Gold Collector Vinyl
        case 8u:  return half3(0.780h, 0.080h, 0.190h); // 09 Liquid Crimson Chrome Vinyl
        case 9u:  return half3(0.060h, 0.260h, 0.860h); // 10 Electric Cobalt Translucent
        case 10u: return half3(0.460h, 0.880h, 0.120h); // 11 Acid Lime Cyber MiniDisc
        case 11u: return half3(0.880h, 0.160h, 0.620h); // 12 Retro Vaporwave Sunset Vinyl
        case 12u: return half3(0.050h, 0.440h, 0.260h); // 13 Brushed Emerald Studio Platter
        default:  return half3(0.050h, 0.052h, 0.058h); // 14 Custom Cover Art Full-Bleed Vinyl
    }
}

static inline half3 v4VinylPaletteAccent(uint variantId) {
    switch (variantId) {
        case 0u:  return half3(0.920h, 0.940h, 0.980h);
        case 1u:  return half3(0.060h, 0.065h, 0.080h);
        case 2u:  return half3(0.280h, 0.920h, 1.000h);
        case 3u:  return half3(0.980h, 0.180h, 0.520h);
        case 4u:  return half3(0.080h, 0.580h, 1.000h);
        case 5u:  return half3(1.000h, 0.400h, 0.140h);
        case 6u:  return half3(0.250h, 0.940h, 0.860h);
        case 7u:  return half3(1.000h, 0.840h, 0.360h);
        case 8u:  return half3(1.000h, 0.260h, 0.340h);
        case 9u:  return half3(0.320h, 0.660h, 1.000h);
        case 10u: return half3(0.680h, 1.000h, 0.240h);
        case 11u: return half3(0.180h, 0.920h, 0.960h);
        case 12u: return half3(0.220h, 0.920h, 0.560h);
        default:  return half3(0.950h, 0.960h, 0.980h);
    }
}

fragment half4 jogV4StudioVinylBakeFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]]
) {
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    half3 ext = jogExteriorColor(u);
    half outerMask = aaCoverage(r - 0.985f);
    half innerBezel = aaCoverage(r - 0.945f);
    half ringTick = aaRing(r, 0.965f, 0.008f);
    half3 bezelCol = mix(half3(0.08h, 0.085h, 0.095h), half3(0.45h, 0.48h, 0.54h), ringTick);
    half3 outCol = mix(ext, bezelCol, outerMask * (1.0h - innerBezel));
    return half4(outCol, 1.0h);
}

fragment half4 jogV4StudioVinylFragment(
    JogFullscreenOut in [[stage_in]],
    constant JogFrameUniforms& u [[buffer(0)]],
    constant float* waveformRing [[buffer(1)]],
    texture2d<half> staticBakedTex [[texture(0)]],
    texture2d<half> customCoverTex [[texture(1)]],
    sampler linearSampler [[sampler(0)]]
) {
    float2 p = centeredJogCoords(in.uv, u.viewportSize);
    float r = length(p);
    half3 pureWhite = jogExteriorColor(u);
    half4 baked = staticBakedTex.sample(linearSampler, in.texUv);
    half headroom = half(clamp(u.edrHeadroom, 1.0f, 2.2f));

    half discMask = aaCoverage(r - 0.942f);
    if (discMask < 0.001h) {
        return half4(mix(pureWhite, baked.rgb, aaCoverage(r - 0.985f)), 1.0h);
    }

    float2 rotP = rotate2D(p, -u.platterAngle);
    float phi = atan2(rotP.y, rotP.x);
    uint skinId = u.skinVariantId % 14u;

    half3 baseCol = v4VinylPalettePrimary(skinId);
    half3 accentCol = v4VinylPaletteAccent(skinId);

    // Custom Cover Art Full-Bleed Vinyl (skinId == 13 or kJogFlagHasCustomCover)
    if ((u.flags & kJogFlagHasCustomCover) != 0u || skinId == 13u) {
        float2 coverUv = rotP * 0.54f + 0.5f;
        half4 cov = customCoverTex.sample(linearSampler, clamp(coverUv, 0.01f, 0.99f));
        if (cov.a > 0.05h) {
            baseCol = mix(baseCol, cov.rgb, 0.88h);
        }
    }

    // Procedural skin surface modulation
    if (skinId == 3u) {
        // Cyber Paint Splatter over Pure White
        float sp1 = valueNoise2D(rotP * 14.0f);
        float sp2 = valueNoise2D(rotP * 22.0f + 5.2f);
        half splat = half(smoothstep(0.64f, 0.72f, sp1));
        half splat2 = half(smoothstep(0.68f, 0.76f, sp2));
        baseCol = mix(baseCol, accentCol, splat * 0.92h);
        baseCol = mix(baseCol, half3(0.18h, 0.86h, 0.98h), splat2 * 0.88h);
    } else if (skinId == 5u) {
        // Forged Obsidian Carbon flakes
        float flake = valueNoise2D(rotP * 32.0f);
        baseCol += half3(half(0.09f * smoothstep(0.55f, 0.85f, flake)));
    } else if (skinId == 11u) {
        // Retro Vaporwave Sunset split pressing
        half split = half(smoothstep(-0.04f, 0.04f, rotP.y));
        baseCol = mix(half3(0.88h, 0.14h, 0.58h), half3(0.10h, 0.78h, 0.94h), split);
    }

    // Anisotropic PBR microgrooves + dual-ring studio bow specular + recessed rim drop shadow
    float grooveWave = 0.5f + 0.5f * sin(r * 420.0f);
    float bow = pow(abs(sin((phi - u.platterAngle * 0.15f) * 2.0f)), 3.2f);
    half rimShadow = half(1.0f - 0.34f * smoothstep(0.86f, 0.942f, r));
    half grooveShade = half(0.86f + 0.14f * grooveWave + 0.28f * bow * smoothstep(0.30f, 0.90f, r)) * rimShadow;
    baseCol *= grooveShade;

    // Holographic prismatic diffraction (skinId == 6)
    if (skinId == 6u) {
        float prism = 0.5f + 0.5f * sin(phi * 3.0f + r * 24.0f);
        half3 rainbow = half3(half(0.5f + 0.5f * sin(prism * 6.28f)), half(0.5f + 0.5f * sin(prism * 6.28f + 2.09f)), half(0.5f + 0.5f * sin(prism * 6.28f + 4.18f)));
        baseCol = mix(baseCol, rainbow, 0.42h);
    }

    // Center label & spindle hub
    half labelMask = aaCoverage(r - 0.34f);
    half spindleMask = aaCoverage(r - 0.065f);
    baseCol = mix(baseCol, accentCol * 0.85h, labelMask * 0.85h);
    baseCol = mix(baseCol, half3(0.04h, 0.04h, 0.05h), spindleMask);

    // Beat-phase rim glow + strobe LED dots + rotating cue index needle
    float strobeDot = pow(max(0.0f, cos(phi * 24.0f)), 16.0f) * smoothstep(0.895f, 0.905f, r) * (1.0f - smoothstep(0.922f, 0.932f, r));
    half rimGlow = aaRing(r, 0.915f, 0.012f) * half(0.35f + 0.65f * u.audioEnergy);
    float needleBand = smoothstep(0.35f, 0.37f, rotP.y) * (1.0f - smoothstep(0.90f, 0.92f, rotP.y));
    half needleMask = half((1.0f - smoothstep(0.010f, 0.018f, abs(rotP.x))) * needleBand);
    half waveCov = evaluateCircularWaveform(phi, r, 0.62f, 0.016f + 0.014f * u.audioEnergy, waveformRing);

    // Subtle S-shaped studio tonearm silhouette & brushed chrome highlight in top-right quadrant
    float armX = p.x - (0.68f - 0.14f * sin((p.y + 0.2f) * 3.1f));
    float armBand = smoothstep(-0.35f, -0.30f, p.y) * (1.0f - smoothstep(0.75f, 0.80f, p.y));
    half armMask = half((1.0f - smoothstep(0.014f, 0.022f, abs(armX))) * armBand);
    baseCol = mix(baseCol, half3(0.78h, 0.82h, 0.88h), armMask * 0.75h);

    half3 emissive = accentCol * (rimGlow * 0.78h + needleMask * 1.15h + waveCov * 0.35h + half(strobeDot) * 0.85h);
    half3 lit = applyEDREmissive(baseCol, emissive, headroom);
    half3 finalCol = mix(baked.rgb, lit, discMask);
    return half4(mix(pureWhite, finalCol, aaCoverage(r - 0.985f)), 1.0h);
}
