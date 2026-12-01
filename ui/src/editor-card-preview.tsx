import { useEffect, useRef, useState } from 'react';
import { CanvasThumbnail } from './canvas-file-preview';
import { fileThumbnail, type FileThumbnail } from './file-thumbnail';
import { requestPlaybackSource } from './media-playback';
import type { AssetRef } from './project-api';
import { videoFormat } from './video-player';

export type EditorInput = { nodeId: string; asset: AssetRef };
type Preview = FileThumbnail | { kind: 'video'; src: string };

function PassiveVideo({ src, active }: { src: string; active: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (active) void element.play().catch(() => {});
    else element.pause();
    return () => element.pause();
  }, [active, src]);
  return <video ref={video} src={src} className="asset-card-preview editor-preview-video"
    aria-hidden="true" tabIndex={-1} muted loop playsInline preload="metadata" disablePictureInPicture disableRemotePlayback />;
}

export function EditorCardPreview({ projectId, nodeId, input, active }: {
  projectId: string; nodeId: string; input: EditorInput; active: boolean;
}) {
  const [revision, refresh] = useState(0);
  const [preview, setPreview] = useState<Preview | null>();
  const loaded = useRef(-1);
  const original = useRef<string>(undefined);
  const { asset, nodeId: sourceId } = input;
  const { format, versionId } = asset;
  const video = videoFormat(format) ? format : undefined;

  useEffect(() => window.forge?.project.onLiveEditorChanged?.((project, node) => {
    if (project === projectId && node === nodeId) refresh(value => value + 1);
  }), [projectId, nodeId]);

  useEffect(() => () => {
    if (original.current) void window.forge?.project.videoRelease(original.current);
  }, []);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active || loaded.current === revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { projectId, nodeId, versionId, video: Boolean(video), docxPage: format === 'docx' };

    async function load() {
      const reply = await requestPlaybackSource(() => api!.liveEditorCardPreview(request), signal);
      if (signal.aborted || !reply) return;
      if (!reply.ok && reply.error.code === 'SOURCE_CHANGED') return;
      let next: Preview | undefined;
      if (reply.ok && reply.value) {
        next = reply.value.kind === 'video' ? reply.value : await fileThumbnail(reply.value, signal);
      } else if (reply.ok && video) {
        if (!original.current) {
          const opened = await requestPlaybackSource(() => api!.videoOpen({
            projectId, nodeId: sourceId, versionId, format: video, inline: true,
            compatibility: video === 'mkv' || video === 'mov' ? 'playback' : undefined,
          }), signal);
          if (opened?.ok) {
            if (signal.aborted) { void api!.videoRelease(opened.value.src); return; }
            original.current = opened.value.src;
          }
        }
        if (original.current) next = { kind: 'video', src: original.current };
      }
      if (signal.aborted) return;
      if (original.current && (next?.kind !== 'video' || next.src !== original.current)) {
        void api!.videoRelease(original.current);
        original.current = undefined;
      }
      loaded.current = revision;
      setPreview(next ?? null);
    }
    void load().catch(() => {
      if (!signal.aborted) setPreview(current => current ?? null);
    });
    return () => controller.abort();
  }, [active, format, nodeId, projectId, revision, sourceId, versionId, video]);

  return <div className="editor-card-preview" role="group" aria-label="Editor file preview">
    {preview?.kind === 'video' ? <PassiveVideo src={preview.src} active={active} /> :
      <CanvasThumbnail format={format} thumbnail={preview} />}
  </div>;
}
