import { useEffect, useRef, useState } from 'react';
import {
  AnimationMixer, Box3, Color, DirectionalLight, HemisphereLight, Object3D, PerspectiveCamera, Scene, Sphere,
  Vector3, WebGLRenderer, type Camera, type OrthographicCamera,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MediaControls } from './media-controls';
import { disposeModel, loadModel } from './model-loader';
import type { AssetSelection, ModelAsset, ModelFormat } from './project-api';

type SceneOptions = { duration: number; rate: number; first: number; frames?: number; clips: string[]; cameras: string[] };
type Controls = { seek: (value: number) => void; play: () => void; clip: (index: number) => void; camera: (index: number) => void };
let thumbnails: Promise<void> = Promise.resolve();

export default function ModelViewer({ name, format, projectId, nodeId, versionId, thumbnail = false, active = true }: AssetSelection & {
  name: string; format: ModelFormat; thumbnail?: boolean; active?: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const control = useRef<Controls>(null);
  const [error, setError] = useState('');
  const [poster, setPoster] = useState<string>();
  const [options, setOptions] = useState<SceneOptions>();
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);

  useEffect(() => {
    const target = surface.current;
    const api = window.forge?.project;
    if (!active || !target || !api || poster) return;
    const controller = new AbortController();
    const { signal } = controller;
    let lease: ModelAsset | undefined;
    let renderer: WebGLRenderer | undefined;
    let orbit: OrbitControls | undefined;
    let observer: ResizeObserver | undefined;
    let model: Object3D | undefined;
    let animationFrame = 0;

    const release = () => {
      window.cancelAnimationFrame(animationFrame);
      observer?.disconnect();
      orbit?.dispose();
      if (model) disposeModel(model);
      renderer?.dispose();
      renderer?.forceContextLoss();
      renderer?.domElement.remove();
      if (lease) void api.modelRelease(lease.id).catch(() => {});
      model = undefined;
      renderer = undefined;
      lease = undefined;
      control.current = null;
    };

    const open = async () => {
      if (signal.aborted) return;
      const reply = await api.modelOpen({ projectId, nodeId, versionId, thumbnail });
      if (!reply.ok) throw new Error(reply.error.message);
      if (signal.aborted) { void api.modelRelease(reply.value.id).catch(() => {}); return; }
      const asset = lease = reply.value;
      const initial = await loadModel(asset, format, signal);
      if (signal.aborted) { disposeModel(initial.scene); return; }
      model = initial.scene;
      const scene = new Scene();
      scene.background = new Color(0xf0f1ef);
      scene.add(model);
      const cameras: Camera[] = [];
      let lights = 0;
      model.traverse(object => {
        if ('isCamera' in object) cameras.push(object as Camera);
        if ('isLight' in object) lights++;
      });
      if (!lights) {
        scene.add(new HemisphereLight(0xffffff, 0x686868, 2));
        const key = new DirectionalLight(0xffffff, 2.2);
        key.position.set(3, 5, 2);
        scene.add(key);
      }
      const bounds = new Box3().setFromObject(model).getBoundingSphere(new Sphere());
      if (!Number.isFinite(bounds.radius) || bounds.radius <= 0) throw new Error('The file contains no visible 3D geometry.');
      const { center, radius } = bounds;
      const freeCamera = new PerspectiveCamera(42, 1, radius / 1000, radius * 300);
      freeCamera.position.copy(center).addScaledVector(new Vector3(1, .65, 1).normalize(), radius * 3.4);
      let camera: Camera = freeCamera;
      let cameraIndex = -1;
      const canvas = renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: thumbnail });
      canvas.domElement.setAttribute('aria-label', name + ' 3D model');
      target.append(canvas.domElement);
      const render = () => canvas.render(scene, camera);
      const resize = () => {
        const width = thumbnail ? 360 : Math.max(1, target.clientWidth);
        const height = thumbnail ? 220 : Math.max(1, target.clientHeight);
        canvas.setPixelRatio(thumbnail ? 1 : Math.min(2, window.devicePixelRatio));
        canvas.setSize(width, height, thumbnail);
        freeCamera.aspect = width / height;
        freeCamera.updateProjectionMatrix();
        if (camera !== freeCamera && (camera as PerspectiveCamera).isPerspectiveCamera) {
          const source = camera as PerspectiveCamera;
          source.aspect = width / height;
          source.updateProjectionMatrix();
        } else if (camera !== freeCamera && (camera as OrthographicCamera).isOrthographicCamera) {
          (camera as OrthographicCamera).updateProjectionMatrix();
        }
        render();
      };
      freeCamera.lookAt(center);
      if (thumbnail) {
        resize();
        setPoster(canvas.domElement.toDataURL('image/png'));
        release();
        return;
      }

      orbit = new OrbitControls(freeCamera, canvas.domElement);
      orbit.target.copy(center);
      orbit.minDistance = radius / 50;
      orbit.maxDistance = radius * 150;
      orbit.update();
      orbit.addEventListener('change', render);
      observer = new ResizeObserver(resize);
      observer.observe(target);
      resize();

      const clips = initial.clips;
      const mixer = new AnimationMixer(initial.scene);
      let clipIndex = 0;
      let position = 0;
      let running = false;
      let started = 0;
      let frame = 0;
      let selectedFrame = 0;
      let readingFrame = false;
      const baked = asset.animation;
      const duration = () => baked ? baked.count / baked.rate : clips[clipIndex]?.duration ?? 0;
      const describe = () => setOptions({ duration: duration(), rate: baked?.rate ?? 30, first: baked?.start ?? 1,
        frames: baked?.count, clips: clips.map((clip, index) => clip.name || 'Animation ' + (index + 1)),
        cameras: cameras.map((camera, index) => camera.name || 'Camera ' + (index + 1)) });

      async function updateGeometry() {
        if (!baked || readingFrame || frame === selectedFrame) return;
        readingFrame = true;
        const index = selectedFrame;
        try {
          const next = await loadModel(asset, format, signal, asset.base + 'frame-' + index + '.glb');
          if (signal.aborted) { disposeModel(next.scene); return; }
          if (model) { scene.remove(model); disposeModel(model); }
          model = next.scene;
          scene.add(model);
          if (cameraIndex >= 0) {
            const current: Camera[] = [];
            model.traverse(object => { if ('isCamera' in object) current.push(object as Camera); });
            camera = current[cameraIndex] ?? freeCamera;
          }
          frame = index;
          render();
        } catch (problem) {
          if (!signal.aborted) setError(problem instanceof Error ? problem.message : 'Could not read the Alembic frame.');
        } finally {
          readingFrame = false;
          if (!signal.aborted && index !== selectedFrame) void updateGeometry();
        }
      }
      const seek = (value: number) => {
        position = Math.max(0, Math.min(duration(), value));
        setTime(position);
        if (baked) {
          selectedFrame = Math.min(baked.count - 1, Math.floor(position * baked.rate));
          void updateGeometry();
        } else if (clips[clipIndex]) {
          mixer.setTime(position);
          render();
        }
      };
      const tick = (now: number) => {
        if (!running) return;
        seek((now - started) / 1000 % duration());
        animationFrame = requestAnimationFrame(tick);
      };
      const switchClip = (index: number) => {
        mixer.stopAllAction();
        clipIndex = index;
        const clip = clips[index];
        if (clip) mixer.clipAction(clip).play();
        if (running) started = performance.now();
        seek(0);
        describe();
      };
      control.current = {
        seek: value => { if (running) started = performance.now() - value * 1000; seek(value); },
        play: () => {
          if (!duration()) return;
          running = !running;
          setPlaying(running);
          if (running) {
            started = performance.now() - (position >= duration() ? 0 : position * 1000);
            animationFrame = requestAnimationFrame(tick);
          } else cancelAnimationFrame(animationFrame);
        },
        clip: switchClip,
        camera: index => {
          cameraIndex = index;
          camera = cameras[index] ?? freeCamera;
          if (orbit) orbit.enabled = camera === freeCamera;
          resize();
        },
      };
      switchClip(0);
    };
    const loading = (thumbnail ? thumbnails.then(open) : open()).catch(problem => {
      if (!signal.aborted) {
        setError(problem instanceof Error ? problem.message : 'Could not open the 3D scene.');
        release();
      }
    });
    if (thumbnail) thumbnails = loading;
    return () => { controller.abort(); release(); };
  }, [active, format, name, nodeId, poster, projectId, thumbnail, versionId]);

  if (poster) return <img className="asset-card-preview" alt={name + ' 3D preview'} src={poster} draggable={false} />;
  const label = options && Math.min(options.frames ?? Infinity, 1 + Math.floor(time * options.rate)) + options.first - 1;
  return <section className={thumbnail ? 'asset-model-preview' : 'model-viewer'}>
    <div ref={surface} className="model-surface" />
    {error && <p role="alert">{error}</p>}
    {!thumbnail && options && <>
      {(options.cameras.length > 0 || options.clips.length > 1) && <div className="model-viewer-selectors">
        {options.cameras.length > 0 && <label>Camera <select defaultValue={-1}
          onChange={event => control.current?.camera(Number(event.currentTarget.value))}>
          <option value={-1}>Orbit</option>
          {options.cameras.map((camera, index) => <option key={index} value={index}>{camera}</option>)}
        </select></label>}
        {options.clips.length > 1 && <label>Animation <select
          onChange={event => control.current?.clip(Number(event.currentTarget.value))}>
          {options.clips.map((clip, index) => <option key={index} value={index}>{clip}</option>)}
        </select></label>}
      </div>}
      {(options.frames ? options.frames > 1 : options.duration > 0) && <MediaControls media="animation"
        time={time} duration={options.duration} playing={playing} frame={'Frame ' + label}
        onPlayPause={() => control.current?.play()} onSeek={value => control.current?.seek(value)} />}
    </>}
  </section>;
}
