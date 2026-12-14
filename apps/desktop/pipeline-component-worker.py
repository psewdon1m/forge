"""Offline inference for Forge Pipeline image components."""

from functools import lru_cache
from hashlib import sha256
import json
import os
from queue import Empty, Queue
from pathlib import Path
import sys
from threading import Thread

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageChops, ImageOps

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


@lru_cache(maxsize=4)
def session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(6, os.cpu_count() or 1)
    options.inter_op_num_threads = 1
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def image_tensor(image, size):
    pixels = np.asarray(image.resize(size, Image.Resampling.BILINEAR), dtype=np.float32)
    normalized = (pixels / 255 - MEAN) / STD
    return np.ascontiguousarray(normalized.transpose(2, 0, 1)[None])


def mask_image(values, size):
    if values.ndim != 2 or not np.isfinite(values).all():
        raise ValueError("Invalid model output")
    byte_mask = np.round(np.clip(values, 0, 1) * 255).astype(np.uint8)
    return Image.fromarray(byte_mask).resize(size, Image.Resampling.BILINEAR)


def birefnet(directory, image):
    model = session(directory / "model.onnx")
    logits = model.run(["output_image"], {"input_image": image_tensor(image, (1024, 1024))})[0][0, 0]
    return mask_image(1 / (1 + np.exp(-np.clip(logits, -80, 80))), image.size)


def depth_map(directory, image):
    model = session(directory / "model.onnx")
    scale = 518 / max(image.size)
    size = tuple(max(14, round(dimension * scale / 14) * 14) for dimension in image.size)
    depth = model.run(["predicted_depth"], {"pixel_values": image_tensor(image, size)})[0].squeeze()
    low, high = np.percentile(depth, (1, 99))
    values = np.zeros_like(depth) if high <= low else (depth - low) / (high - low)
    return mask_image(values, image.size)


@lru_cache(maxsize=1)
def sam3_model(directory):
    from osam._models.sam3 import Sam3

    class LocalSam3(Sam3):
        """Use only the four image sessions verified by Forge's installer."""

        def __init__(self):
            self._inference_sessions = {
                role: session(directory / f"sam3_{role}.onnx")
                for role in ("image_encoder", "point_decoder", "language_encoder", "decoder")
            }

    return LocalSam3()


def pixel_mask(annotation, size):
    mask = Image.new("L", size)
    if annotation is not None and annotation.mask is not None and annotation.bounding_box is not None:
        box = annotation.bounding_box
        mask.paste(Image.fromarray(annotation.mask.astype(np.uint8) * 255), (box.xmin, box.ymin))
    return mask


_last_image = None


def select_object(directory, image, settings, probe=False):
    from osam._types import Prompt

    global _last_image
    model = sam3_model(directory)
    key = (directory, image.size, sha256(image.tobytes()).digest())
    if _last_image is None or _last_image[0] != key:
        _last_image = (key, model.encode_image(image=np.asarray(image)))
    embedding = _last_image[1]
    points = settings["points"]
    coords = [(p["x"] * (image.width - 1), p["y"] * (image.height - 1)) for p in points]
    labels = [int(p["include"]) for p in points]
    text = settings["prompt"].strip()
    candidate = settings["candidate"]
    annotations = []
    if text:
        annotations = model.decode(
            embedding=embedding, prompt=Prompt(texts=[text], max_annotations=32)
        )
        annotations.sort(key=lambda annotation: annotation.score or 0, reverse=True)
    if coords:
        box = None
        if text and annotations:
            def matches(annotation):
                mask = pixel_mask(annotation, image.size)
                return sum(bool(mask.getpixel((round(x), round(y)))) == include
                           for (x, y), include in zip(coords, labels))

            annotations.sort(key=matches, reverse=True)
            selected = annotations[min(candidate, len(annotations) - 1)].bounding_box
            if selected is not None:
                box = (selected.xmin, selected.ymin, selected.xmax, selected.ymax)
        annotations = model.decode(
            embedding=embedding, prompt=Prompt(points=coords, point_labels=labels, box=box)
        )
        candidate = 0
    if probe:
        model.decode(embedding=embedding, prompt=Prompt(points=[(12, 12)], point_labels=[1]))
    return pixel_mask(annotations[candidate] if candidate < len(annotations) else None, image.size)


def run(component, directory, image, settings, probe=False):
    if component == "biRefNetV2":
        return birefnet(directory, image)
    if component == "parallax":
        return depth_map(directory, image)
    if component == "sam3":
        return select_object(directory, image, settings, probe)
    raise ValueError("Unknown Pipeline component")


def process_files(component, directory, arguments):
    input_file, settings_file, output_file = map(Path, arguments)
    with Image.open(input_file) as source:
        image = source.convert("RGB")
    settings = json.loads(settings_file.read_text(encoding="utf-8"))
    output = run(component, directory, image, settings)
    with output_file.open("xb") as destination:
        output.save(destination, format="PNG")


def serve(component, directory):
    queue = Queue(maxsize=1)

    def listen():
        for line in sys.stdin:
            queue.put(line)
        queue.put(None)

    Thread(target=listen, daemon=True).start()
    while True:
        try:
            request = queue.get(timeout=90)
        except Empty:
            return
        if request is None:
            return
        try:
            process_files(component, directory, json.loads(request))
            print("ok", flush=True)
        except Exception:
            print("failed", flush=True)


def main():
    mode, component, directory, *arguments = sys.argv[1:]
    if mode == "--probe":
        image = Image.new("RGB", (40, 32), (10, 25, 45))
        image.paste((230, 210, 150), (4, 4, 24, 24))
        output = run(component, Path(directory), image,
                     {"prompt": "square", "points": [], "candidate": 0}, probe=True)
        if output.size != image.size or output.mode != "L":
            raise ValueError("Model probe returned an invalid image")
    elif mode == "--cutout" and component == "biRefNetV2" and len(arguments) == 2:
        source_file, output_file = map(Path, arguments)
        with Image.open(source_file) as source:
            if source.width * source.height > 100_000_000:
                raise ValueError("Image exceeds the Auto Mask pixel limit")
            image = ImageOps.exif_transpose(source).convert("RGBA")
        foreground = birefnet(Path(directory), image.convert("RGB"))
        image.putalpha(ImageChops.multiply(image.getchannel("A"), foreground))
        with output_file.open("xb") as destination:
            image.save(destination, format="PNG")
    elif mode == "--run" and len(arguments) == 3:
        process_files(component, Path(directory), arguments)
    elif mode == "--worker" and not arguments:
        serve(component, Path(directory))
    else:
        raise ValueError("Invalid Pipeline component request")


if __name__ == "__main__":
    main()
