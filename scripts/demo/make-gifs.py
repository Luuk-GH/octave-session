"""Makes the README highlight GIFs (media/gifs/*.gif) from the scenes recorded by run-demo.mjs with
DEMO_SCRIPT=highlights.js DEMO_SCREEN=1 DEMO_W=1440 DEMO_H=900 (and DEMO_WS=C:\\demo\\octave-demo).

Each scene is cropped, scaled and gets a caption band below it with the key or action the driver noted
(<rec dir>/captions.txt). Usage: python make-gifs.py <rec dir> <out dir> [scene ...]
(needs: pip install pillow imageio-ffmpeg)
"""
import os
import shutil
import subprocess
import sys
import tempfile

import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont

REC, OUT = sys.argv[1], sys.argv[2]
ONLY = set(sys.argv[3:])
FPS = 12
HOLD = 1.8        # seconds the last frame stays before the GIF loops
CAPTION_S = 3.0   # how long a caption stays (unless the next one comes first)
BAND = 40         # caption band height (output pixels)
BG = (24, 24, 24)
KEY_BG = (60, 60, 60)
FG = (230, 230, 230)
DIM = (165, 165, 165)
F = 'C:/Windows/Fonts/'
f_key = ImageFont.truetype(F + 'seguisb.ttf', 18)
f_txt = ImageFont.truetype(F + 'segoeui.ttf', 18)

# scene: (crop box x0, y0, x1, y1 in the 1440x900 window frame, output width); y 843 cuts off the status bar
SCENES = {
    'run':            ((8, 44, 1428, 892), 1000),
    'commandwindow':  ((538, 44, 1428, 843), 800),
    'history':        ((538, 448, 1428, 843), 800),
    'pathcompletion': ((538, 448, 1428, 843), 800),
    'input':          ((538, 448, 1428, 843), 800),
    'debug':          ((8, 44, 1428, 892), 1000),
    'workspace':      ((8, 44, 1428, 892), 1000),
    'viewer':         ((8, 44, 1428, 892), 1000),
    'hover':          ((90, 44, 1420, 640), 1000),
}


def captions(scene):
    path = os.path.join(REC, 'captions.txt')
    out = []
    if os.path.exists(path):
        for line in open(path, encoding='utf-8'):
            s, t, text = line.rstrip('\n').split('\t', 2)
            if s == scene:
                out.append((int(t) / 1000, text))
    return out


def caption_at(caps, t):
    cur = None
    for i, (t0, text) in enumerate(caps):
        t1 = caps[i + 1][0] if i + 1 < len(caps) else t0 + CAPTION_S
        if t0 <= t < min(t1, t0 + CAPTION_S):
            cur = text
    return cur


def draw_caption(im, text):
    """'KEY  rest' draws KEY as a key cap and the rest as plain text; text without a double blank is plain."""
    d = ImageDraw.Draw(im)
    y = im.height - BAND
    d.rectangle((0, y, im.width, im.height), fill=BG)
    if not text:
        return
    key, _, rest = text.partition('  ') if '  ' in text else ('', '', text)
    x = 14
    if key:
        w = d.textlength(key, font=f_key)
        d.rounded_rectangle((x, y + 7, x + w + 16, y + BAND - 7), radius=5, fill=KEY_BG)
        d.text((x + 8, y + BAND / 2), key, font=f_key, fill=FG, anchor='lm')
        x += w + 28
    d.text((x, y + BAND / 2), rest, font=f_txt, fill=DIM if key else FG, anchor='lm')


def main() -> None:
    ff = imageio_ffmpeg.get_ffmpeg_exe()
    os.makedirs(OUT, exist_ok=True)
    for scene, ((x0, y0, x1, y1), width) in SCENES.items():
        if ONLY and scene not in ONLY:
            continue
        d = os.path.join(REC, 'frames', scene)
        frames = sorted(f for f in os.listdir(d) if f.endswith('.jpg'))
        times = [int(t) for t in open(os.path.join(d, 'times.txt')).read().split()]
        n = min(len(frames), len(times)) - 1          # the last frame may be taken after the scene ended
        caps = captions(scene)
        tmp = tempfile.mkdtemp()
        height = round((y1 - y0) * width / (x1 - x0))
        with open(os.path.join(tmp, 'list.txt'), 'w') as lst:
            for i in range(n):
                im = Image.open(os.path.join(d, frames[i])).crop((x0, y0, x1, y1)).resize((width, height), Image.LANCZOS)
                canvas = Image.new('RGB', (width, height + BAND), BG)
                canvas.paste(im, (0, 0))
                draw_caption(canvas, caption_at(caps, times[i] / 1000))
                p = os.path.join(tmp, f'{i:05d}.png')
                canvas.save(p)
                dur = (times[i + 1] - times[i]) / 1000 if i + 1 < n else HOLD
                lst.write(f"file '{p.replace(os.sep, '/')}'\nduration {dur:.3f}\n")
            lst.write(f"file '{os.path.join(tmp, f'{n - 1:05d}.png').replace(os.sep, '/')}'\n")
        out = os.path.join(OUT, f'{scene}.gif')
        vf = (f'fps={FPS},split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];'
              '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle')
        subprocess.run([ff, '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', os.path.join(tmp, 'list.txt'),
                        '-vf', vf, '-loop', '0', out], check=True)
        shutil.rmtree(tmp)
        secs = (times[n - 1] - times[0]) / 1000 + HOLD
        print(f'{out}: {os.path.getsize(out) // 1024} KB, {n} frames, {secs:.1f} s')


if __name__ == '__main__':
    main()
