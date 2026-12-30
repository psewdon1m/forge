"""Generate deterministic, non-private materials for the Forge acceptance suite."""
import io
import json
from pathlib import Path
import sys
import wave

from PIL import Image, ImageDraw, ImageFont
import numpy as np
import pymupdf
import docx
import pptx
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
import trimesh
import cv2

root=Path(sys.argv[1])
root.mkdir(parents=True,exist_ok=True)
im = Image.new("RGB",(850,260),"white")
d = ImageDraw.Draw(im)
d.text((50,70),"ORION ZX-418",font=ImageFont.truetype("arial.ttf",72),fill="black")
im.save(root/"scan.png")
pdf=pymupdf.open()
p=pdf.new_page(width=850,height=260)
p.insert_image(p.rect,filename=str(root/"scan.png"))
pdf.save(str(root/"scan.pdf"))
doc=docx.Document()
doc.add_heading("Camera specifications",0)
t=doc.add_table(2,2)
t.cell(0,0).text="Orion ZX-418"
t.cell(1,0).text="The camera body is resistant to rain and moisture."
t.cell(1,1).text="14 kg"
doc.save(root/"table.docx")
deck=pptx.Presentation()
slide=deck.slides.add_slide(deck.slide_layouts[6])
data=CategoryChartData()
data.categories=["Orion","Zephyr"]
data.add_series("Mass",(14,24))
slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1), Inches(6), Inches(4), data)
slide.notes_slide.notes_text_frame.text="ZX-418"
deck.save(root/"chart.pptx")
im=Image.new("RGB",(320,320),"white")
ImageDraw.Draw(im).ellipse((40,40,280,280),fill="red")
im.save(root/"a.png")
im=Image.new("RGB",(320,320),"white")
ImageDraw.Draw(im).rectangle((40,40,280,280),fill="blue")
im.save(root/"b.png")
rate=48000
with wave.open(str(root/"tone.wav"),'wb') as out:
    out.setparams((1,2,rate,0,"NONE","NONE"))
    out.writeframes((np.sin(2*np.pi*440*np.arange(rate*5)/rate)*16000).astype("<i2").tobytes())
clip=cv2.VideoWriter(str(root/"scene.avi"),cv2.VideoWriter_fourcc(*"MJPG"),10,(320,320))
for i in range(50):
    arr=np.full((320,320,3),255,dtype=np.uint8)
    if 17<=i<=24:
        cv2.circle(arr,(160,160),120,(0,0,255),-1)
    clip.write(arr)
clip.release()
scene=trimesh.Scene()
scene.add_geometry(trimesh.creation.box(),node_name="first",geom_name="Orion")
scene.graph.update(frame_to="second",geometry="Orion",matrix=trimesh.transformations.translation_matrix([3,0,0]))
scene.export(str(root/"box.glb"))
(root/"missing.gltf").write_text(json.dumps({"asset":{"version":"2.0"},"buffers":[{"uri":"missing.bin","byteLength":1234}]}))
(root/"notes.srt").write_text("1\n00:00:00,000 --> 00:00:04,000\nOrion ZX-418 weather test\n",encoding="utf-8")
