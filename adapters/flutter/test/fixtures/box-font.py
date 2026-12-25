"""Prints the "fonts" of dimensions.json, the shared layout reference: a regular and a bold font in which every printable
ASCII character is a square of 1 em that reaches 0.8 em above the baseline. Text then has the same size in every browser and
on every device. Needs fontTools (pip install fonttools); the output is the same every time."""
import base64
import io
import json
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

def box(weight):
    pen = TTGlyphPen(None)
    for x, y in [(0, -200), (0, 800), (1000, 800), (1000, -200)]:
        (pen.lineTo if (x, y) != (0, -200) else pen.moveTo)((x, y))
    pen.closePath()
    font = FontBuilder(1000, isTTF=True)
    font.setupGlyphOrder(['.notdef', 'space', 'box'])
    font.setupCharacterMap({32: 'space', **{code: 'box' for code in range(33, 127)}})
    font.setupGlyf({'.notdef': pen.glyph(), 'space': TTGlyphPen(None).glyph(), 'box': pen.glyph()})
    font.setupHorizontalMetrics({name: (1000, 0) for name in ['.notdef', 'space', 'box']})
    font.setupHorizontalHeader(ascent=800, descent=-200)
    bold = weight == 700
    font.setupNameTable({'familyName': 'Box', 'styleName': 'Bold' if bold else 'Regular'})
    font.setupOS2(sTypoAscender=800, sTypoDescender=-200, sTypoLineGap=0, usWinAscent=800, usWinDescent=200,
                  usWeightClass=weight, fsSelection=0x20 if bold else 0x40)
    font.setupPost(keepGlyphNames=False)
    font.font['head'].macStyle = 1 if bold else 0
    font.font['head'].created = font.font['head'].modified = 0
    font.font.recalcTimestamp = False
    out = io.BytesIO()
    font.save(out)
    return base64.b64encode(out.getvalue()).decode()

print(json.dumps({str(weight): box(weight) for weight in (400, 700)}))
