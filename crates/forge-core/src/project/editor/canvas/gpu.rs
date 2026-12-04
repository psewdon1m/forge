use std::{
    cell::{OnceCell, RefCell},
    panic::{AssertUnwindSafe, catch_unwind},
    rc::{Rc, Weak},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use image::RgbaImage;
use wgpu::util::DeviceExt;

use super::{GpuStep, WorkingImage};
use crate::editor::{Alpha, Range, TransformMapping};

const MAX_STORAGE_BYTES: u64 = 800_000_000;

thread_local! {
    static RENDERER: RefCell<OnceCell<Option<Renderer>>> = const { RefCell::new(OnceCell::new()) };
}

struct Renderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    kernel: wgpu::ComputePipeline,
    layout: wgpu::BindGroupLayout,
    last_source: Option<(Weak<WorkingImage>, wgpu::Buffer)>,
    failed: Arc<AtomicBool>,
    storage_limit: u64,
}

impl Renderer {
    fn new() -> Option<Self> {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::DX12,
            ..Default::default()
        });
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            ..Default::default()
        }))?;
        if matches!(adapter.get_info().device_type, wgpu::DeviceType::Cpu) {
            return None;
        }
        let limits = adapter.limits();
        let storage_limit = MAX_STORAGE_BYTES
            .min(u64::from(limits.max_storage_buffer_binding_size))
            .min(limits.max_buffer_size);
        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                required_limits: wgpu::Limits {
                    max_buffer_size: storage_limit,
                    max_storage_buffer_binding_size: storage_limit as u32,
                    ..wgpu::Limits::default()
                },
                ..Default::default()
            },
            None,
        ))
        .ok()?;
        let failed = Arc::new(AtomicBool::new(false));
        let failure = failed.clone();
        device.on_uncaptured_error(Box::new(move |_| failure.store(true, Ordering::Relaxed)));
        let failure = failed.clone();
        device.set_device_lost_callback(move |_, _| failure.store(true, Ordering::Relaxed));
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Forge Pipeline"),
            source: wgpu::ShaderSource::Wgsl(include_str!("gpu.wgsl").into()),
        });
        let kernel = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Forge image processing"),
            layout: None,
            module: &shader,
            entry_point: Some("render"),
            compilation_options: Default::default(),
            cache: None,
        });
        if failed.load(Ordering::Relaxed) {
            return None;
        }
        let layout = kernel.get_bind_group_layout(0);
        Some(Self {
            device,
            queue,
            kernel,
            layout,
            last_source: None,
            failed,
            storage_limit,
        })
    }

    fn source(&mut self, source: &Rc<WorkingImage>, bytes: &[u8]) -> wgpu::Buffer {
        if let Some((owner, buffer)) = &self.last_source
            && owner
                .upgrade()
                .is_some_and(|image| Rc::ptr_eq(&image, source))
        {
            return buffer.clone();
        }
        let buffer = self
            .device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Forge input image"),
                contents: bytes,
                usage: wgpu::BufferUsages::STORAGE,
            });
        // The CPU owns the lifetime of the only persistent image.
        self.last_source =
            (Rc::strong_count(source) > 1).then(|| (Rc::downgrade(source), buffer.clone()));
        buffer
    }

    fn buffer(&self, size: u64, usage: wgpu::BufferUsages) -> wgpu::Buffer {
        self.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size,
            usage,
            mapped_at_creation: false,
        })
    }

    fn render(&mut self, source: &Rc<WorkingImage>, steps: &[GpuStep]) -> Option<RgbaImage> {
        let (width, height, bytes, mut floats) = match source.as_ref() {
            WorkingImage::Bytes(image) => (
                image.width(),
                image.height(),
                image.as_raw().as_slice(),
                false,
            ),
            WorkingImage::Float(image, _) => (
                image.width(),
                image.height(),
                bytemuck::cast_slice(image.as_raw()),
                true,
            ),
        };
        let pixels = u64::from(width) * u64::from(height);
        let rgba_size = pixels * 4;
        if pixels * 16 > self.storage_limit || (!floats && steps.is_empty()) {
            return None;
        }
        let linear = source.linear();
        let mut stages = Vec::with_capacity(steps.len() + 1);
        let mut byte_semantics = !floats;
        for step in steps {
            let mut params = [0u32; 28];
            params[..3].copy_from_slice(&[width, height, u32::from(floats)]);
            match *step {
                GpuStep::Transform(value) => {
                    let Some(TransformMapping {
                        adjustment,
                        pivot,
                        scale,
                        sin,
                        cos,
                    }) = value.mapping(width, height)
                    else {
                        continue;
                    };
                    // Large off-canvas coordinates or very small scales lose subpixel accuracy in f32.
                    if adjustment
                        .into_iter()
                        .chain(pivot)
                        .any(|value| value.abs() > 16_384.0)
                        || scale.iter().any(|value| value.abs() < 0.05)
                    {
                        return None;
                    }
                    params[4] = u32::from(byte_semantics);
                    set_floats(
                        &mut params[8..16],
                        &[
                            pivot[0],
                            pivot[1],
                            adjustment[0],
                            adjustment[1],
                            cos,
                            sin,
                            scale[0],
                            scale[1],
                        ],
                    );
                }
                GpuStep::Tonal(settings, controls) => {
                    params[3] = 1;
                    params[4] = u32::from(controls.reverse) * 2
                        + u32::from(controls.clip_black) * 4
                        + u32::from(controls.clip_white) * 8;
                    params[5] = controls
                        .channels
                        .into_iter()
                        .enumerate()
                        .fold(0, |bits, (index, value)| bits | u32::from(value) << index);
                    params[6] = match controls.range {
                        Range::Master => 0,
                        Range::Shadows => 1,
                        Range::Midtones => 2,
                        Range::Highlights => 3,
                    };
                    params[7] = match controls.alpha {
                        Alpha::Preserve => 0,
                        Alpha::Grade => 1,
                        Alpha::Unpremultiply => 2,
                    };
                    set_floats(
                        &mut params[16..25],
                        &[
                            settings.gain as f64,
                            settings.lift as f64,
                            settings.gamma as f64,
                            settings.contrast as f64,
                            settings.input_low as f64,
                            settings.input_high as f64,
                            settings.output_low as f64,
                            settings.output_high as f64,
                            settings.brightness as f64,
                        ],
                    );
                    byte_semantics = false;
                }
            }
            floats = true;
            stages.push(params);
        }
        if !floats {
            return None;
        }
        let mut display = [0u32; 28];
        display[..5].copy_from_slice(&[width, height, 1, 2, u32::from(linear) * 16]);

        let input = self.source(source, bytes);
        let work: Vec<_> = (0..stages.len().min(2))
            .map(|_| self.buffer(pixels * 16, wgpu::BufferUsages::STORAGE))
            .collect();
        let pixels_out = self.buffer(
            rgba_size,
            wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        );
        let staging = self.buffer(
            rgba_size,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let mut previous = &input;
        for (index, params) in stages.iter().chain([&display]).enumerate() {
            let destination = if index == stages.len() {
                &pixels_out
            } else {
                &work[index % work.len()]
            };
            let params = self
                .device
                .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                    label: None,
                    contents: bytemuck::cast_slice(params),
                    usage: wgpu::BufferUsages::UNIFORM,
                });
            let bindings = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: None,
                layout: &self.layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: previous.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: destination.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: params.as_entire_binding(),
                    },
                ],
            });
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&self.kernel);
            pass.set_bind_group(0, &bindings, &[]);
            pass.dispatch_workgroups(width.div_ceil(16), height.div_ceil(8), 1);
            previous = destination;
        }
        encoder.copy_buffer_to_buffer(&pixels_out, 0, &staging, 0, rgba_size);
        self.queue.submit([encoder.finish()]);
        let slice = staging.slice(..);
        let (send, receive) = mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |result| {
            let _ = send.send(result);
        });
        let start = Instant::now();
        loop {
            let _ = self.device.poll(wgpu::Maintain::Poll);
            if let Ok(result) = receive.try_recv() {
                result.ok()?;
                break;
            }
            if self.failed.load(Ordering::Relaxed) || start.elapsed() > Duration::from_secs(5) {
                self.failed.store(true, Ordering::Relaxed);
                return None;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        if self.failed.load(Ordering::Relaxed) {
            return None;
        }
        let bytes = slice.get_mapped_range().to_vec();
        staging.unmap();
        RgbaImage::from_raw(width, height, bytes)
    }
}

fn set_floats(target: &mut [u32], values: &[f64]) {
    for (word, value) in target.iter_mut().zip(values) {
        *word = (*value as f32).to_bits();
    }
}

pub(super) fn discard_source() {
    RENDERER.with_borrow_mut(|cell| {
        if let Some(Some(renderer)) = cell.get_mut() {
            renderer.last_source = None;
        }
    });
}

pub(super) fn render(source: &Rc<WorkingImage>, steps: &[GpuStep]) -> Option<RgbaImage> {
    // Initialization and readback overhead dominate tiny images.
    if source.area() < 1_000_000 {
        return None;
    }
    RENDERER.with_borrow_mut(|cell| {
        cell.get_or_init(|| catch_unwind(Renderer::new).ok().flatten());
        let slot = cell.get_mut()?;
        let renderer = slot.as_mut()?;
        let output = catch_unwind(AssertUnwindSafe(|| renderer.render(source, steps)));
        match output {
            Ok(output) if !renderer.failed.load(Ordering::Relaxed) => output,
            _ => {
                *slot = None;
                None
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::ColorEncoding;
    use super::*;
    use crate::editor::{Grade, GradeMode, ProcessingControls, Transform};
    use image::{Rgba, Rgba32FImage};

    #[test]
    fn preserves_color_and_alpha_across_float_pipeline() {
        let Some(mut renderer) = Renderer::new() else {
            assert!(
                std::env::var_os("FORGE_TEST_REQUIRE_GPU").is_none(),
                "A hardware GPU is required for this test"
            );
            return;
        };
        let picture = Rgba32FImage::from_fn(640, 400, |x, y| {
            Rgba([
                x as f32 / 500.0,
                y as f32 / 400.0,
                0.24,
                if x % 16 < 3 { 0.0 } else { 0.75 },
            ])
        });
        let transform: Transform = serde_json::from_str(r#"{"units":"relative","center":[0.52,0.45],
            "pivot":[0.5,0.5],"sizeAspect":true,"size":0.93,"aspect":1.2,"angle":13.2,"flipX":false,"flipY":true}"#).unwrap();
        let settings = Grade {
            gain: 1.21,
            gamma: 0.84,
            lift: -0.017,
            ..Default::default()
        };
        let controls = ProcessingControls {
            alpha: Alpha::Unpremultiply,
            range: Range::Midtones,
            clip_white: true,
            ..Default::default()
        };
        let expected = WorkingImage::Float(
            settings.apply(
                GradeMode::Tonal,
                controls,
                transform.render_float(picture.clone()),
                None,
            ),
            ColorEncoding::LinearSrgb,
        )
        .display();
        let actual = renderer
            .render(
                &Rc::new(WorkingImage::Float(picture, ColorEncoding::LinearSrgb)),
                &[
                    GpuStep::Transform(transform),
                    GpuStep::Tonal(settings, controls),
                ],
            )
            .expect("The GPU must render the full image");
        assert_eq!(expected.dimensions(), actual.dimensions());
        assert!(
            expected
                .as_raw()
                .iter()
                .zip(actual.as_raw())
                .all(|(&a, &b)| a.abs_diff(b) <= 1),
            "GPU and CPU image samples differ by more than one byte level"
        );
    }
}
