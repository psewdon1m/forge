struct Parameters {
    dimensions: vec4<u32>,
    flags: vec4<u32>,
    pivot: vec4<f32>,
    rotation: vec4<f32>,
    tone: vec4<f32>,
    levels: vec4<f32>,
    brightness: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> input: array<u32>;
@group(0) @binding(1) var<storage, read_write> output: array<u32>;
@group(0) @binding(2) var<uniform> params: Parameters;

fn rgba(index: u32) -> vec4<f32> {
    if (params.dimensions.z == 0u) {
        return unpack4x8unorm(input[index]);
    }
    let p = index * 4u;
    return bitcast<vec4<f32>>(vec4<u32>(input[p], input[p + 1u], input[p + 2u], input[p + 3u]));
}

fn sample(x: i32, y: i32) -> vec4<f32> {
    if (x < 0 || y < 0 || x >= i32(params.dimensions.x) || y >= i32(params.dimensions.y)) {
        return vec4<f32>(0.0);
    }
    let p = rgba(u32(y) * params.dimensions.x + u32(x));
    return vec4<f32>(p.rgb * p.a, p.a);
}

fn transform(position: vec2<f32>) -> vec4<f32> {
    let shifted = position + vec2<f32>(0.5) - params.pivot.xy - params.pivot.zw;
    let c = params.rotation.x;
    let s = params.rotation.y;
    let uv = vec2<f32>(c * shifted.x + s * shifted.y, -s * shifted.x + c * shifted.y)
        / params.rotation.zw + params.pivot.xy - vec2<f32>(0.5);
    let p = vec2<i32>(floor(uv));
    let f = fract(uv);
    let result = mix(mix(sample(p.x, p.y), sample(p.x + 1, p.y), f.x),
                     mix(sample(p.x, p.y + 1), sample(p.x + 1, p.y + 1), f.x), f.y);
    if (result.a <= 0.0) { return vec4<f32>(0.0); }
    let straight = vec4<f32>(result.rgb / result.a, result.a);
    if ((params.flags.x & 1u) != 0u) {
        if (result.a * 255.0 < 0.5) { return vec4<f32>(0.0); }
        return floor(clamp(straight, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0 + 0.5) / 255.0;
    }
    return straight;
}

fn signed_power(value: f32, exponent: f32) -> f32 {
    return sign(value) * pow(abs(value), exponent);
}

fn tonal(value: f32) -> f32 {
    let gain = params.tone.x;
    let lift = params.tone.y;
    let gamma = params.tone.z;
    let contrast = params.tone.w;
    let brightness = params.brightness.x;
    let pivot = 0.18;
    let lv = params.levels;
    if ((params.flags.x & 2u) != 0u) {
        var x = lv.x + (value - lv.z) * (lv.y - lv.x) / (lv.w - lv.z);
        x = (x - brightness - pivot) / contrast + pivot;
        return (signed_power(x, gamma) - lift) / gain;
    }
    var x = signed_power(value * gain + lift, 1.0 / gamma);
    x = (x - pivot) * contrast + pivot + brightness;
    return lv.z + (x - lv.x) * (lv.w - lv.z) / (lv.y - lv.x);
}

fn finish(value: f32) -> f32 {
    var x = value;
    if ((params.flags.x & 4u) != 0u) { x = max(x, 0.0); }
    if ((params.flags.x & 8u) != 0u) { x = min(x, 1.0); }
    return x;
}

fn grade(p: vec4<f32>) -> vec4<f32> {
    let unpremultiply = params.flags.w == 2u && p.a > 0.0;
    var rgb = p.rgb;
    if (unpremultiply) { rgb /= p.a; }
    let luma = clamp(dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    var weight = 1.0;
    switch params.flags.z {
        case 1u: { weight = clamp(1.0 - 2.0 * luma, 0.0, 1.0); }
        case 2u: { weight = clamp(1.0 - abs(2.0 * luma - 1.0), 0.0, 1.0); }
        case 3u: { weight = clamp(2.0 * luma - 1.0, 0.0, 1.0); }
        default: {}
    }
    for (var channel = 0u; channel < 3u; channel++) {
        if ((params.flags.y & (1u << channel)) != 0u) {
            rgb[channel] = finish(rgb[channel] + (tonal(rgb[channel]) - rgb[channel]) * weight);
        }
    }
    if (unpremultiply) { rgb *= p.a; }
    var alpha = p.a;
    if (params.flags.w == 1u) { alpha = finish(alpha + (tonal(alpha) - alpha) * weight); }
    return vec4<f32>(rgb, alpha);
}

fn srgb(value: f32) -> f32 {
    if (value <= 0.0031308) { return value * 12.92; }
    return 1.055 * pow(value, 1.0 / 2.4) - 0.055;
}

fn display(p: vec4<f32>) -> u32 {
    var color = p;
    if ((params.flags.x & 16u) != 0u) { color = vec4<f32>(srgb(p.r), srgb(p.g), srgb(p.b), p.a); }
    let packed = vec4<u32>(floor(clamp(color, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0 + 0.5));
    return packed.r | (packed.g << 8u) | (packed.b << 16u) | (packed.a << 24u);
}

@compute @workgroup_size(16, 8)
fn render(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x >= params.dimensions.x || id.y >= params.dimensions.y) { return; }
    let index = id.y * params.dimensions.x + id.x;
    let operation = params.dimensions.w;
    if (operation == 2u) {
        output[index] = display(rgba(index));
        return;
    }
    var p: vec4<f32>;
    if (operation == 0u) { p = transform(vec2<f32>(id.xy)); }
    else { p = grade(rgba(index)); }
    let words = bitcast<vec4<u32>>(p);
    let pixel = index * 4u;
    output[pixel] = words.x;
    output[pixel + 1u] = words.y;
    output[pixel + 2u] = words.z;
    output[pixel + 3u] = words.w;
}
