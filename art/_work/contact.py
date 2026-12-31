from PIL import Image
import glob,os
fs=sorted(glob.glob(r"art\_work\th_*.png"))
W=200
im=Image.new("RGB",(W*4,(W+20)*((len(fs)+3)//4)),"white")
from PIL import ImageDraw
d=ImageDraw.Draw(im)
for i,f in enumerate(fs):
    t=Image.open(f).convert("RGB").resize((W,W))
    x=(i%4)*W; y=(i//4)*(W+20)
    im.paste(t,(x,y)); d.text((x+4,y+W+4),os.path.basename(f)[3:-4],fill="black")
im.save(r"art\_work\contact.png")
