"""Offline, bounded document and media workers. Input paths are assigned by main."""
import base64
import contextlib
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import zipfile

runtime = Path(sys.prefix)
encoders = {}
TEXT = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
VISION = "Qdrant/clip-ViT-B-32-vision"
CAPTION = "Qdrant/clip-ViT-B-32-text"


def embedding(items, model):
    from fastembed import TextEmbedding, ImageEmbedding
    if model not in encoders:
        kind = ImageEmbedding if model == VISION else TextEmbedding
        encoders[model] = kind(model, threads=2, cache_dir=str(runtime / "vectors"), local_files_only=True)
    return [base64.b64encode(row.astype("<f4").tobytes()).decode() for row in encoders[model].embed(items, batch_size=16)]


def frame(image, ocr=False):
    original = image.size
    image.thumbnail((1000, 800))
    result = {"width": image.width, "height": image.height, "sourceSize":original,
              "coordinateScale":[original[0]/image.width,original[1]/image.height]}
    import numpy as np
    import cv2
    # Only label uniform, high-saturation shapes. Return locations, not an object identity.
    rgb=np.asarray(image.convert("RGB"))
    hsv=cv2.cvtColor(rgb,cv2.COLOR_RGB2HSV)
    h,s,v=cv2.split(hsv)
    shapes=[]
    for color,region in [("red",(h<=9)|(h>=170)),("blue",(h>=100)&(h<130)),("green",(h>=40)&(h<=80)),("yellow",(h>=20)&(h<=35))]:
        mask=(region&(s>145)&(v>90)).astype("uint8")
        if mask.mean()<0.015:
            continue
        contours,_=cv2.findContours(mask,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for c in sorted(contours,key=cv2.contourArea,reverse=True)[:4]:
            area=cv2.contourArea(c)
            if area<image.width*image.height*.015:
                continue
            perimeter=cv2.arcLength(c,True)
            x,y,w,hh=cv2.boundingRect(c)
            shape="circle" if 4*math.pi*area/(perimeter**2)>.83 else "rectangle" if area/(w*hh)>.94 else "region"
            shapes.append({"label":color+" "+shape,"box":[x,y,w,hh],"method":"HSV contour"})
    if shapes:
        result["regions"]=shapes
    if ocr:
        import numpy as np
        from rapidocr_onnxruntime import RapidOCR
        if "ocr" not in encoders:
            encoders["ocr"] = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
        lines, _ = encoders["ocr"](np.array(image.convert("RGB"))[:, :, ::-1])
        result["ocr"] = [{"box": x[0], "text": x[1], "score": round(float(x[2]), 3)} for x in (lines or [])]
    out = io.BytesIO()
    image.convert("RGB").save(out, "JPEG", quality=79)
    result["preview"] = base64.b64encode(out.getvalue()).decode()
    return result


def limit_zip(p):
    with zipfile.ZipFile(p) as archive:
        if len(archive.infolist()) > 10000 or sum(i.file_size for i in archive.infolist()) > 512*1024**2:
            raise ValueError("Office package exceeds limits")


def inspect_file(p, options):
    from PIL import Image
    ext = p.suffix.lower()
    blocks, warnings = [], []
    basic = options.get("depth") == "Basic"
    deep = options.get("depth") == "Deep"
    ocr = not basic and options.get("ocr", True)

    def add(address, text, **data):
        if len(blocks) >= 20000:
            raise ValueError("Too many blocks")
        blocks.append({"address": str(address), "text": str(text), "data": data})

    def visual(address, im, label, read):
        data = frame(im, read)
        add(address, label + "\n" + "\n".join(x["text"] for x in data.get("ocr", [])) +
            " ".join(x["label"] for x in data.get("regions",[])), **data)

    if ext in (".docx", ".xlsx", ".pptx", ".odt"):
        limit_zip(p)
    if ext == ".pdf":
        import pymupdf
        with pymupdf.open(p) as doc:
            if doc.needs_pass:
                raise ValueError("Encrypted PDF")
            pages = [int(options["page"])-1] if options.get("page") else range(len(doc))
            for i in pages:
                page = doc[i]
                text = page.get_text(sort=True)
                if not text.strip() and not ocr:
                    warnings.append(f"Page {i+1} needs OCR")
                if not text.strip() or options.get("page") or deep:
                    pix = page.get_pixmap(matrix=pymupdf.Matrix(1.6,1.6), alpha=False)
                    visual(f"Page {i+1}", Image.frombytes("RGB", (pix.width, pix.height), pix.samples), text, ocr and not text.strip())
                else:
                    for j, b in enumerate(page.get_text("blocks", sort=True)):
                        if b[4].strip():
                            add(f"Page {i+1} · block {j+1}", b[4], box=list(b[:4]), page=i+1)
    elif ext == ".docx":
        from docx import Document
        doc = Document(p)
        for i, para in enumerate(doc.paragraphs):
            if para.text.strip():
                add(f"Paragraph {i+1}", para.text, style=para.style.name if para.style else "")
        for i, table in enumerate(doc.tables):
            for j, row in enumerate(table.rows):
                add(f"Table {i+1} · row {j+1}", " | ".join(c.text for c in row.cells))
        if not basic:
            for rel in doc.part.rels.values():
                if not rel.is_external and rel.reltype.endswith("/image"):
                    try:
                        visual("Embedded image "+rel.rId,Image.open(io.BytesIO(rel.target_part.blob)),"Document image",ocr)
                    except Exception:
                        warnings.append("Image unavailable "+rel.rId)
    elif ext == ".odt":
        from defusedxml import ElementTree
        with zipfile.ZipFile(p) as z:
            root = ElementTree.fromstring(z.read("content.xml"))
            for i, item in enumerate(root.iter()):
                if item.tag.rsplit("}", 1)[-1] in ("p","h"):
                    add(f"Block {i}", "".join(item.itertext()))
    elif ext == ".pptx":
        from pptx import Presentation
        slides = Presentation(p).slides
        for i, slide in enumerate(slides):
            if slide._element.get("show") == "0" and not options.get("hidden"):
                warnings.append(f"Slide {i+1} hidden")
                continue
            for shape in slide.shapes:
                loc = f"Slide {i+1} · {shape.name}"
                if shape.has_text_frame:
                    add(loc, shape.text)
                if shape.has_table:
                    for j, row in enumerate(shape.table.rows):
                        add(loc + f" · row {j+1}", " | ".join(c.text for c in row.cells))
                if shape.has_chart:
                    for series in shape.chart.series:
                        add(loc, f"{series.name}: {list(series.values)}",
                            categories=[c.label for c in shape.chart.plots[0].categories],
                            values=list(series.values),boxEMU=[shape.left,shape.top,shape.width,shape.height])
                if shape.shape_type == 13 and not basic:
                    visual(loc, Image.open(io.BytesIO(shape.image.blob)), loc, ocr)
            if slide.has_notes_slide and options.get("notes"):
                add(f"Slide {i+1} · speaker notes", slide.notes_slide.notes_text_frame.text)
    elif ext == ".xlsx":
        import openpyxl
        book, cached = [openpyxl.load_workbook(p, read_only=True, data_only=v, keep_links=False) for v in (False,True)]
        for sheet in book:
            if sheet.sheet_state != "visible" and not options.get("hidden"):
                continue
            for j, (row, saved) in enumerate(zip(sheet.values, cached[sheet.title].values)):
                add(f"{sheet.title} · row {j+1}", " | ".join("" if v is None else str(v) for v in row),
                    values=list(saved),formulas={i:x for i,x in enumerate(row) if isinstance(x,str) and x.startswith("=")})
        book.close()
        cached.close()
    elif ext in (".csv",".tsv"):
        import csv
        with p.open("r",encoding="utf-8-sig",newline="") as stream:
            for i,row in enumerate(csv.reader(stream,delimiter="," if ext==".csv" else "\t")):
                add(f"Row {i+1}"," | ".join(row),cells=row)
    elif ext in (".srt",".vtt"):
        import re
        text=p.read_text(encoding="utf-8-sig",errors="replace")
        for i,block in enumerate(re.split(r"\r?\n\s*\r?\n",text)):
            lines=block.splitlines()
            index=next((j for j,line in enumerate(lines) if "-->" in line),None)
            if index is not None:
                add(f"Transcript · {lines[index]}", " ".join(lines[index+1:]),cue=i+1,interval=lines[index],language=options.get("language"))
        warnings.append("Transcript only · no visual or acoustic evidence")
    elif ext in (".cr2",".cr3",".nef",".arw",".dng",".raf",".rw2",".orf"):
        import rawpy
        with rawpy.imread(str(p)) as raw:
            pixels=raw.raw_image_visible
            add("RAW sensor",f"{raw.sizes.width}×{raw.sizes.height} · white level {raw.white_level}",
                peak=int(pixels.max()),black=raw.black_level_per_channel,mean=float(pixels.mean()))
            visual("Developed preview",Image.fromarray(raw.postprocess(half_size=True,use_camera_wb=True)),"RAW · half-size preview",ocr)
    elif ext in (".jpg",".jpeg",".png",".gif",".webp",".tif",".tiff",".bmp",".exr"):
        if ext == ".exr":
            import cv2
            im = cv2.imread(str(p),cv2.IMREAD_UNCHANGED)
            if im is None:
                raise ValueError("Decoder unavailable")
            import numpy as np
            add("EXR channels","Linear pixel range",minimum=float(np.nanmin(im)),maximum=float(np.nanmax(im)),channels=im.shape[-1])
            im = Image.fromarray((np.clip(im[:,:,:3][:,:,::-1],0,1)**(1/2.2)*255).astype(np.uint8))
            warnings.append("Display preview, not raw photometry")
        else:
            im = Image.open(p)
        label = f"{ext[1:].upper()} {im.width}×{im.height} {im.mode} · orientation {im.getexif().get(274, 1)}"
        if options.get("box"):
            im = im.crop(tuple(options["box"]))
        visual("Image", im, label, ocr)
    elif ext == ".fbx":
        import ufbx
        scene=ufbx.load_memory(p.read_bytes(),load_external_files=False)
        total=inst=vertices=0
        for mesh in scene.meshes:
            faces=mesh.num_triangles
            vertices+=mesh.num_vertices
            total+=faces
            inst+=faces*len(mesh.instances)
            add(mesh.name,f"{mesh.num_vertices} vertices · {faces} triangles",polygons=mesh.num_faces,instances=len(mesh.instances))
        add("Geometry",f"{vertices} mesh vertices · {total} triangles · {inst} instanced triangles",
            vertices=vertices,triangles=total,instancedTriangles=inst,definition="FBX control points · ufbx")
    elif ext in (".usd",".usda",".usdc",".usdz"):
        from pxr import Sdf
        if ext==".usdz":
            limit_zip(p)
        layer=Sdf.Layer.OpenAsAnonymous(str(p))
        refs=list(layer.GetExternalReferences())
        if refs:
            warnings.append("Unresolved USD references · "+", ".join(refs)[:200])
        paths=[]
        layer.Traverse("/",paths.append)
        total=vertices=0
        for key in paths:
            prim=layer.GetPrimAtPath(key) if key.IsPrimPath() else None
            if prim and prim.typeName=="Mesh":
                points=prim.attributes.get("points")
                counts=prim.attributes.get("faceVertexCounts")
                if points is None or counts is None or points.default is None or counts.default is None:
                    warnings.append("Mesh requires composition or a time sample")
                    continue
                v=len(points.default)
                triangles=sum(max(0,n-2) for n in counts.default)
                vertices+=v
                total+=triangles
                add(str(key),f"{v} points · {triangles} triangulated faces",vertices=v,triangles=triangles)
        if vertices and not warnings:
            add("Geometry",f"{vertices} points · {total} triangles",vertices=vertices,triangles=total,definition="USD local layer · default time · fan triangulation")
        else:
            add("Manifest","USD local layer only. Composite geometry unknown.")
    elif ext in (".ply",".stl",".glb",".gltf",".off",".obj"):
        import trimesh
        if ext == ".gltf":
            model = json.loads(p.read_text(encoding="utf-8"))
            for item in model.get("buffers", []) + model.get("images", []):
                if "uri" in item and not item["uri"].startswith("data:"):
                    warnings.append("External dependency missing · " + item["uri"][:160])
            if warnings:
                add("Manifest","Missing external dependencies. Geometry not verified.")
                return {"blocks":blocks, "warnings":warnings}
        if ext in (".gltf",".glb"):
            if ext==".glb":
                with p.open("rb") as stream:
                    header=stream.read(20)
                    if header[:4]!=b"glTF" or int.from_bytes(header[12:16],"little")>16*1024*1024:
                        raise ValueError("Invalid GLB manifest")
                    model=json.loads(stream.read(int.from_bytes(header[12:16],"little")))
            for m,mesh in enumerate(model.get("meshes",[])):
                for i,primitive in enumerate(mesh["primitives"]):
                    access=model["accessors"]
                    positions=access[primitive["attributes"]["POSITION"]]["count"]
                    indices=access[primitive["indices"]]["count"] if "indices" in primitive else positions
                    mode=primitive.get("mode",4)
                    tris=indices//3 if mode==4 else max(0,indices-2) if mode in (5,6) else 0
                    add(f"Mesh {m} · primitive {i}",f"POSITION {positions} · {tris} triangles",positions=positions,
                        indices=indices,mode=mode,material=primitive.get("material"),instances=sum(n.get("mesh")==m for n in model.get("nodes",[])))
        scene = trimesh.load_scene(io.BytesIO(p.read_bytes()), file_type=ext[1:], process=False, allow_remote=False)
        total = vertices = 0
        for key, mesh in scene.geometry.items():
            count = len(mesh.vertices)
            faces = len(mesh.faces) if hasattr(mesh,"faces") else 0
            vertices += count
            total += faces
            add(str(key), f"{key}: {count} vertices, {faces} triangles", vertices=count, triangles=faces,
                bounds=mesh.bounds.tolist() if mesh.bounds is not None else None,
                units=mesh.units, uv=getattr(mesh.visual,"uv",None) is not None,
                watertight=bool(mesh.is_watertight) if hasattr(mesh,"is_watertight") else None)
        inst = sum(len(getattr(scene.geometry[scene.graph[n][1]],"faces",[])) for n in scene.graph.nodes_geometry)
        add("Geometry", f"{vertices} mesh vertices · {total} triangles · {inst} instanced triangles",
            vertices=vertices, triangles=total, instancedTriangles=inst, definition="Imported mesh, process=False")
    elif ext in (".mp4",".avi",".mkv",".webm",".mov",".m4v",".wav",".mp3",".flac",".ogg",".aac",".m4a",".opus"):
        import numpy as np
        import imageio_ffmpeg
        import re
        ff = imageio_ffmpeg.get_ffmpeg_exe()
        flags = ["-nostdin","-protocol_whitelist","file,pipe","-i",str(p)]
        if ext in (".mp4",".avi",".mkv",".webm",".mov",".m4v"):
            import cv2
            video = cv2.VideoCapture(str(p))
            fps = video.get(cv2.CAP_PROP_FPS)
            count = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
            if not video.isOpened() or not fps:
                raise ValueError("Video not readable")
            add("Video",f"{count} frames · {fps:g} fps",fps=fps,frames=count)
            if not basic:
                step = 1 if options.get("end") else max(1,round(fps*(0.5 if deep else 2)))
                start = int(options.get("start",0)*fps)
                end = min(count, int(options.get("end",count/fps)*fps))
                video.set(cv2.CAP_PROP_POS_FRAMES,start)
                prev = None
                hits = 0
                for idx in range(start, end):
                    if not video.grab():
                        break
                    if (idx-start)%step:
                        continue
                    ok, arr = video.retrieve()
                    if not ok:
                        continue
                    time = round(video.get(cv2.CAP_PROP_POS_MSEC)/1000,3)
                    small = cv2.resize(arr,(32,18)).astype(float)
                    if step!=1 and prev is not None and np.mean(np.abs(prev-small)) < 13:
                        continue
                    prev = small
                    if hits >= 72:
                        warnings.append("Frame preview limit reached")
                        break
                    visual(f"Frame {idx} · {time}s", Image.fromarray(arr[:,:,::-1]), f"Video {time}s", ocr and (deep or hits<8))
                    hits+=1
                add("Video coverage", f"{hits} frames retained · step {step} frames · scene deduplication {step>1}")
            video.release()
        package = subprocess.run([ff,*flags,"-t","0","-f","null","-"],capture_output=True,timeout=15)
        rate = re.search(r"Audio: .*?(\d+) Hz",package.stderr.decode(errors="ignore"))
        if rate:
            hz = int(rate.group(1))
            if not 1000 <= hz <= 384000:
                raise ValueError("Invalid sample rate")
            start = float(options.get("start",0))
            duration = min(60,float(options.get("end",start+20))-start)
            ch = options.get("channel","mix")
            filt = ["-af","pan=mono|c0=c"+str(0 if ch=="left" else 1)] if ch in ("left","right") else ["-ac","1"]
            samples = subprocess.check_output([ff,"-v","error",*flags,"-ss",str(start),"-t",str(duration),*filt,"-f","f32le","-"],timeout=45)
            x = np.frombuffer(samples,dtype="<f4")
            if len(x) < 32:
                raise ValueError("Insufficient audio")
            n = min(len(x),hz*4)
            hop = n//2
            sections = np.lib.stride_tricks.sliding_window_view(x,n)[::hop][:32]
            win = np.hanning(n)
            power = (np.abs(np.fft.rfft((sections-sections.mean(axis=1)[:,None])*win,axis=1))**2).mean(axis=0)
            peak = int(np.argmax(power[1:]))+1
            freq = round(peak*hz/n,4)
            level = round(float(10*np.log10(max(1e-16,4*power[peak]/(win.sum()**2)))),2)
            silent = level < -100
            add(f"Audio · {ch} · {start}–{start+len(x)/hz:.3f}s", ("No reliable peak" if silent else f"Peak {freq} Hz · {level} dBFS") + f" · {hz} Hz · Hann {n} · Δf {hz/n:.3f} Hz",
                peakHz=None if silent else freq, levelDb=level, resolution=hz/n, hop=hop, sampleRate=hz, window=n, rms=float(np.mean(x**2)**0.5),
                envelope=[float(np.max(np.abs(v))) for v in np.array_split(x,min(128,len(x)))],
                spectrum=[round(float(10*np.log10(max(1e-15,v.max()/max(1e-12,power.max())))),1) for v in np.array_split(power,min(200,len(power)))])
            if not basic:
                width=min(2048,len(x))
                slices=np.lib.stride_tricks.sliding_window_view(x,width)[::max(1,(len(x)-width)//256+1)]
                spect=np.abs(np.fft.rfft(slices*np.hanning(width),axis=1)).T
                db=np.clip(20*np.log10(np.maximum(spect/max(spect.max(),1e-8),1e-5)),-90,0)
                pixels=((db[::-1]+90)*255/90).astype(np.uint8)
                scaled=Image.fromarray(pixels).resize((750,280))
                add("Spectrogram",f"Hann {width} · 0–{hz/2:g} Hz · -90 to 0 dB relative · {ch}",**frame(scaled))
            if options.get("speech",not basic) and not options.get("end"):
                try:
                    from faster_whisper import WhisperModel
                    if "whisper" not in encoders:
                        encoders["whisper"] = WhisperModel("tiny",device="cpu",cpu_threads=2,compute_type="int8",
                            download_root=str(runtime/"speech"),local_files_only=True)
                    pcm = subprocess.check_output([ff,"-v","error",*flags,"-t","3600","-ac","1","-ar","16000","-f","f32le","-"],timeout=120)
                    if len(pcm) >= 3600*16000*4:
                        warnings.append("Transcript limited to first hour")
                    segments,_ = encoders["whisper"].transcribe(np.frombuffer(pcm,dtype="<f4").copy(),vad_filter=True,language=options.get("language") or None)
                    for seg in segments:
                        add(f"Speech · {seg.start:.2f}–{seg.end:.2f}s",seg.text)
                except Exception as exc:
                    warnings.append("Transcription unavailable · "+str(exc)[:220])
    else:
        raise ValueError("No offline decoder")
    if not blocks:
        warnings.append("No content extracted")
    return {"blocks":blocks,"warnings":warnings}


def metrics(groups):
    import psutil
    import time
    seen, result, processes, counts = set(), {}, {}, {}
    def network():
        try:
            current = psutil.net_io_counters()
            return current.bytes_sent + current.bytes_recv
        except (psutil.Error, OSError, AttributeError):
            return None
    initial_net = network()
    start = time.monotonic()
    for name, pid in groups.items():
        if not pid:
            continue
        try:
            root = psutil.Process(pid)
            children = root.children(recursive=True) if name in ("Atomic", "Development", "RAG") else []
            for proc in [root, *children]:
                if proc.pid in seen:
                    continue
                seen.add(proc.pid)
                proc.cpu_percent()
                processes[proc] = name
                try:
                    counters = proc.io_counters()
                    counts[proc] = counters.read_bytes + counters.write_bytes
                except (psutil.Error, OSError, AttributeError):
                    pass
        except psutil.Error:
            pass
    time.sleep(0.13)
    seconds = max(0.01, time.monotonic() - start)
    final_net = network()
    if initial_net is not None and final_net is not None:
        result["Network · system"] = {"network": max(0, round((final_net - initial_net) / seconds))}
    for proc, name in processes.items():
        try:
            row = result.setdefault(name, {"cpu": 0, "ram": 0})
            row["cpu"] += round(proc.cpu_percent() / max(1, os.cpu_count()), 1)
            row["ram"] += proc.memory_info().rss
            if proc in counts:
                counters = proc.io_counters()
                row["io"] = row.get("io", 0) + max(0, round((counters.read_bytes + counters.write_bytes - counts[proc]) / seconds))
        except psutil.Error:
            pass
    try:
        gpu = subprocess.check_output([str(Path(os.environ["SYSTEMROOT"]) / "System32" / "nvidia-smi.exe"), "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"], timeout=2, text=True)
        usage, used, total = (int(v) for v in gpu.splitlines()[0].split(","))
        result["GPU · system"] = {"gpu": usage, "vram": used*1048576, "capacity":total*1048576}
    except Exception:
        pass
    return result


def run(job):
    if job.get("op") == "metrics":
        return metrics(job["groups"])
    if job.get("op") == "vectors":
        name = {"visual":VISION, "caption":CAPTION, "text":TEXT}[job["kind"]]
        values = job["values"]
        if name == VISION:
            from PIL import Image
            values=[Image.open(io.BytesIO(base64.b64decode(x))).convert("RGB") for x in values]
        return embedding(values,name)
    return inspect_file(Path(job["file"]),job.get("options",{}))


if __name__ == "__main__":
    for line in sys.stdin:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                result=run(json.loads(line))
            reply={"value":result}
        except Exception as exc:
            reply={"error":type(exc).__name__+": "+str(exc)[:240]}
        print(json.dumps(reply,default=str,allow_nan=False),flush=True)
