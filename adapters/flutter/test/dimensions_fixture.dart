// Generated copy of fixtures/dimensions.json for device tests, which cannot read host files.
// Written by scripts/layout-reference.mjs --write; renderer_test.dart fails if the two differ.
const dimensionsFixtureJson = r'''{
  "description": "Layout reference shared by the web renderer and the Flutter widgets: where each component of each layout is, as [left, top, width, height] in CSS or logical pixels inside a host of the given width. The rectangles are measured on the web renderer in a real browser (scripts/layout-reference.mjs); the Flutter widgets are checked against them in the VM, in Chrome and on an Android emulator and an iOS simulator. The fonts (box-font.py) make every character a square, so that text has the same size everywhere.",
  "width": 320,
  "fonts": {"400":"AAEAAAAKAIAAAwAgT1MvMkUARkIAAAEoAAAAYGNtYXAAjgHtAAABkAAAAPJnbHlmA24F4AAAAowAAAAaaGVhZGL/QzgAAACsAAAANmhoZWEHCgMiAAAA5AAAACRobXR4A+gAAAAAAYgAAAAIbG9jYQANABoAAAKEAAAACG1heHAABQAGAAABCAAAACBuYW1l7V00/gAAAqgAAAEXcG9zdAADAAAAAAPAAAAAIAABAAAAAQAAXNkEoF8PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAA/zgD6AMgAAAAAwACAAAAAAAAAAEAAAMg/zgAAAPoAAAAAAPoAAEAAAAAAAAAAAAAAAAAAAABAAEAAAADAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwPoAZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwBAACAAfgMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAAD6AAAAAAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQA3gAAAAQABAABAAAAfv//AAAAIP//AAAAAQAEAAAAAQACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAAAAAANAA0ADQABAAD/OAPoAyAAAwAAFREhEQPoyAPo/BgAAAAAAAAMAJYAAQAAAAAAAQADAAAAAQAAAAAAAgAHAAMAAQAAAAAAAwALAAoAAQAAAAAABAALAAoAAQAAAAAABQALABUAAQAAAAAABgALACAAAwABBAkAAQAGACsAAwABBAkAAgAOADEAAwABBAkAAwAWAD8AAwABBAkABAAWAD8AAwABBAkABQAWAFUAAwABBAkABgAWAGtCb3hSZWd1bGFyQm94IFJlZ3VsYXJWZXJzaW9uIDEuMEJveC1SZWd1bGFyAEIAbwB4AFIAZQBnAHUAbABhAHIAQgBvAHgAIABSAGUAZwB1AGwAYQByAFYAZQByAHMAaQBvAG4AIAAxAC4AMABCAG8AeAAtAFIAZQBnAHUAbABhAHIAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","700":"AAEAAAAKAIAAAwAgT1MvMkYsRiIAAAEoAAAAYGNtYXAAjgHtAAABkAAAAPJnbHlmA24F4AAAAowAAAAaaGVhZGMAQzgAAACsAAAANmhoZWEHCgMiAAAA5AAAACRobXR4A+gAAAAAAYgAAAAIbG9jYQANABoAAAKEAAAACG1heHAABQAGAAABCAAAACBuYW1lgcOXLAAAAqgAAAD8cG9zdAADAAAAAAOkAAAAIAABAAAAAQAAMbJAu18PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAA/zgD6AMgAAEAAwACAAAAAAAAAAEAAAMg/zgAAAPoAAAAAAPoAAEAAAAAAAAAAAAAAAAAAAABAAEAAAADAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwPoArwABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAgACAAfgMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAAD6AAAAAAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQA3gAAAAQABAABAAAAfv//AAAAIP//AAAAAQAEAAAAAQACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAIAAgACAAAAAAANAA0ADQABAAD/OAPoAyAAAwAAFREhEQPoyAPo/BgAAAAAAAAMAJYAAQAAAAAAAQADAAAAAQAAAAAAAgAEAAMAAQAAAAAAAwAIAAcAAQAAAAAABAAIAAcAAQAAAAAABQALAA8AAQAAAAAABgAIABoAAwABBAkAAQAGACIAAwABBAkAAgAIACgAAwABBAkAAwAQADAAAwABBAkABAAQADAAAwABBAkABQAWAEAAAwABBAkABgAQAFZCb3hCb2xkQm94IEJvbGRWZXJzaW9uIDEuMEJveC1Cb2xkAEIAbwB4AEIAbwBsAGQAQgBvAHgAIABCAG8AbABkAFYAZQByAHMAaQBvAG4AIAAxAC4AMABCAG8AeAAtAEIAbwBsAGQAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="},
  "cases": [
    {
      "name": "text variants in a column",
      "components": [
        {"id":"root","component":"Column","children":["h1","h2","h3","h4","h5","body","caption"]},
        {"id":"h1","component":"Text","text":"Title","variant":"h1"},
        {"id":"h2","component":"Text","text":"Section","variant":"h2"},
        {"id":"h3","component":"Text","text":"Part","variant":"h3"},
        {"id":"h4","component":"Text","text":"Topic","variant":"h4"},
        {"id":"h5","component":"Text","text":"Detail","variant":"h5"},
        {"id":"body","component":"Text","text":"Body text that needs two lines"},
        {"id":"caption","component":"Text","text":"Small print","variant":"caption"}
      ],
      "rects": {"root":[0,0,320,223.98],"h1":[0,0,320,48],"h2":[0,48,320,36],"h3":[0,84,320,28.08],"h4":[0,112.08,320,24],"h5":[0,136.08,320,19.92],"body":[0,156,320,48],"caption":[0,204,320,19.98]}
    },
    {
      "name": "column, align start",
      "components": [
        {"id":"root","component":"Column","children":["short","long","inner"],"align":"start"},
        {"id":"short","component":"Text","text":"Short"},
        {"id":"long","component":"Text","text":"A text that needs two lines"},
        {"id":"inner","component":"Column","children":["one","three"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"three","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,120],"short":[0,0,80.02,24],"long":[0,24,320,48],"inner":[0,72,80.02,48],"one":[0,72,80.02,24],"three":[0,96,80.02,24]}
    },
    {
      "name": "column, align center",
      "components": [
        {"id":"root","component":"Column","children":["short","long","inner"],"align":"center"},
        {"id":"short","component":"Text","text":"Short"},
        {"id":"long","component":"Text","text":"A text that needs two lines"},
        {"id":"inner","component":"Column","children":["one","three"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"three","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,120],"short":[119.98,0,80.02,24],"long":[0,24,320,48],"inner":[119.98,72,80.02,48],"one":[119.98,72,80.02,24],"three":[119.98,96,80.02,24]}
    },
    {
      "name": "column, align end",
      "components": [
        {"id":"root","component":"Column","children":["short","long","inner"],"align":"end"},
        {"id":"short","component":"Text","text":"Short"},
        {"id":"long","component":"Text","text":"A text that needs two lines"},
        {"id":"inner","component":"Column","children":["one","three"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"three","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,120],"short":[239.98,0,80.02,24],"long":[0,24,320,48],"inner":[239.98,72,80.02,48],"one":[239.98,72,80.02,24],"three":[239.98,96,80.02,24]}
    },
    {
      "name": "column, align stretch",
      "components": [
        {"id":"root","component":"Column","children":["short","long","inner"],"align":"stretch"},
        {"id":"short","component":"Text","text":"Short"},
        {"id":"long","component":"Text","text":"A text that needs two lines"},
        {"id":"inner","component":"Column","children":["one","three"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"three","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,120],"short":[0,0,320,24],"long":[0,24,320,48],"inner":[0,72,320,48],"one":[0,72,320,24],"three":[0,96,320,24]}
    },
    {
      "name": "row, justify start",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"start"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[0,0,48.02,24],"b":[48.02,0,48.02,24],"c":[96.03,0,80.02,24]}
    },
    {
      "name": "row, justify center",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"center"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[71.97,0,48.02,24],"b":[119.98,0,48.02,24],"c":[168,0,80.02,24]}
    },
    {
      "name": "row, justify end",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"end"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[143.95,0,48.02,24],"b":[191.97,0,48.02,24],"c":[239.98,0,80.02,24]}
    },
    {
      "name": "row, justify spaceBetween",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"spaceBetween"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[0,0,48.02,24],"b":[120,0,48.02,24],"c":[239.98,0,80.02,24]}
    },
    {
      "name": "row, justify spaceAround",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"spaceAround"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[23.98,0,48.02,24],"b":[119.98,0,48.02,24],"c":[215.98,0,80.02,24]}
    },
    {
      "name": "row, justify spaceEvenly",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"spaceEvenly"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"},
        {"id":"c","component":"Text","text":"Three"}
      ],
      "rects": {"root":[0,0,320,24],"a":[35.98,0,48.02,24],"b":[119.98,0,48.02,24],"c":[204,0,80.02,24]}
    },
    {
      "name": "row, align start",
      "components": [
        {"id":"root","component":"Row","children":["tall","low","box"],"align":"start"},
        {"id":"tall","component":"Text","text":"Big","variant":"h1"},
        {"id":"low","component":"Text","text":"Low","variant":"caption"},
        {"id":"box","component":"Column","children":["one","two"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"two","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,48],"tall":[0,0,96.02,48],"low":[96.02,0,39.98,19.98],"box":[136,0,48.02,48],"one":[136,0,48.02,24],"two":[136,24,48.02,24]}
    },
    {
      "name": "row, align center",
      "components": [
        {"id":"root","component":"Row","children":["tall","low","box"],"align":"center"},
        {"id":"tall","component":"Text","text":"Big","variant":"h1"},
        {"id":"low","component":"Text","text":"Low","variant":"caption"},
        {"id":"box","component":"Column","children":["one","two"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"two","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,48],"tall":[0,0,96.02,48],"low":[96.02,14,39.98,19.98],"box":[136,0,48.02,48],"one":[136,0,48.02,24],"two":[136,24,48.02,24]}
    },
    {
      "name": "row, align end",
      "components": [
        {"id":"root","component":"Row","children":["tall","low","box"],"align":"end"},
        {"id":"tall","component":"Text","text":"Big","variant":"h1"},
        {"id":"low","component":"Text","text":"Low","variant":"caption"},
        {"id":"box","component":"Column","children":["one","two"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"two","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,48],"tall":[0,0,96.02,48],"low":[96.02,28.02,39.98,19.98],"box":[136,0,48.02,48],"one":[136,0,48.02,24],"two":[136,24,48.02,24]}
    },
    {
      "name": "row, align stretch",
      "components": [
        {"id":"root","component":"Row","children":["tall","low","box"],"align":"stretch"},
        {"id":"tall","component":"Text","text":"Big","variant":"h1"},
        {"id":"low","component":"Text","text":"Low","variant":"caption"},
        {"id":"box","component":"Column","children":["one","two"]},
        {"id":"one","component":"Text","text":"One"},
        {"id":"two","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,48],"tall":[0,0,96.02,48],"low":[96.02,0,39.98,48],"box":[136,0,48.02,48],"one":[136,0,48.02,24],"two":[136,24,48.02,24]}
    },
    {
      "name": "row, a long text beside a short one",
      "components": [
        {"id":"root","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"Id"},
        {"id":"b","component":"Text","text":"A longer label"}
      ],
      "rects": {"root":[0,0,320,24],"a":[0,0,32.02,24],"b":[32.02,0,224.02,24]}
    },
    {
      "name": "row, a long text shrinks and wraps",
      "components": [
        {"id":"root","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"Id"},
        {"id":"b","component":"Text","text":"A label that is longer than the row"}
      ],
      "rects": {"root":[0,0,320,72],"a":[0,0,32.02,72],"b":[32.02,0,287.98,72]}
    },
    {
      "name": "row, two long texts share the width",
      "components": [
        {"id":"root","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"First text of the row"},
        {"id":"b","component":"Text","text":"A second text that is much longer than the first"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,97.39,96],"b":[97.39,0,222.61,96]}
    },
    {
      "name": "row, a word is not broken",
      "components": [
        {"id":"root","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"Unbreakable"},
        {"id":"b","component":"Text","text":"A label with several short words"}
      ],
      "rects": {"root":[0,0,320,120],"a":[0,0,176.02,120],"b":[176.02,0,143.98,120]}
    },
    {
      "name": "row, three texts of different lengths",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"]},
        {"id":"a","component":"Text","text":"One two three"},
        {"id":"b","component":"Text","text":"Four"},
        {"id":"c","component":"Text","text":"Five six seven eight"}
      ],
      "rects": {"root":[0,0,320,72],"a":[0,0,100.84,72],"b":[100.84,0,64.02,72],"c":[164.86,0,155.14,72]}
    },
    {
      "name": "row of columns",
      "components": [
        {"id":"root","component":"Row","children":["left","right"]},
        {"id":"left","component":"Column","children":["a","b"]},
        {"id":"a","component":"Text","text":"Name"},
        {"id":"b","component":"Text","text":"Address line"},
        {"id":"right","component":"Column","children":["c","d"]},
        {"id":"c","component":"Text","text":"Ada"},
        {"id":"d","component":"Text","text":"One street, some city"}
      ],
      "rects": {"root":[0,0,320,72],"left":[0,0,116.36,72],"a":[0,0,116.36,24],"b":[0,24,116.36,48],"right":[116.36,0,203.64,72],"c":[116.36,0,203.64,24],"d":[116.36,24,203.64,48]}
    },
    {
      "name": "row in a column in a row",
      "components": [
        {"id":"root","component":"Row","children":["side","main"]},
        {"id":"side","component":"Text","text":"Side"},
        {"id":"main","component":"Column","children":["head","line"]},
        {"id":"head","component":"Text","text":"Head","variant":"h2"},
        {"id":"line","component":"Row","children":["x","y"],"justify":"spaceBetween"},
        {"id":"x","component":"Text","text":"X"},
        {"id":"y","component":"Text","text":"Yes"}
      ],
      "rects": {"root":[0,0,320,60],"side":[0,0,64.02,60],"main":[64.02,0,96,60],"head":[64.02,0,96,36],"line":[64.02,36,96,24],"x":[64.02,36,16.02,24],"y":[112,36,48.02,24]}
    },
    {
      "name": "cards in a row and in a column",
      "components": [
        {"id":"root","component":"Column","children":["first","pair"]},
        {"id":"first","component":"Card","child":"inside"},
        {"id":"inside","component":"Text","text":"Inside a card"},
        {"id":"pair","component":"Row","children":["left","right"],"justify":"spaceBetween"},
        {"id":"left","component":"Card","child":"l"},
        {"id":"l","component":"Text","text":"Left"},
        {"id":"right","component":"Card","child":"r"},
        {"id":"r","component":"Text","text":"Right"}
      ],
      "rects": {"root":[0,0,320,48],"first":[0,0,320,24],"inside":[0,0,320,24],"pair":[0,24,320,24],"left":[0,24,64.02,24],"l":[0,24,64.02,24],"right":[239.98,24,80.02,24],"r":[239.98,24,80.02,24]}
    },
    {
      "name": "row in a card",
      "components": [
        {"id":"root","component":"Card","child":"line"},
        {"id":"line","component":"Row","children":["a","b"],"justify":"end"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,24],"line":[0,0,320,24],"a":[223.97,0,48.02,24],"b":[271.98,0,48.02,24]}
    },
    {
      "name": "heading in a card",
      "components": [
        {"id":"root","component":"Card","child":"head"},
        {"id":"head","component":"Text","text":"Big","variant":"h1"}
      ],
      "rects": {"root":[0,0,320,48],"head":[0,0,320,48]}
    },
    {
      "name": "caption in a card",
      "components": [
        {"id":"root","component":"Card","child":"c"},
        {"id":"c","component":"Text","text":"Small","variant":"caption"}
      ],
      "rects": {"root":[0,0,320,19.98],"c":[0,0,320,19.98]}
    },
    {
      "name": "narrow columns, aligned in the middle",
      "components": [
        {"id":"root","component":"Column","children":["row"],"align":"center"},
        {"id":"row","component":"Row","children":["a","b"]},
        {"id":"a","component":"Column","children":["a1","a2"],"align":"end"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Eleven"},
        {"id":"b","component":"Text","text":"Two"}
      ],
      "rects": {"root":[0,0,320,48],"row":[87.98,0,144.03,48],"a":[87.98,0,96.02,48],"a1":[135.98,0,48.02,24],"a2":[87.98,24,96.02,24],"b":[184,0,48.02,48]}
    },
    {
      "name": "empty text",
      "components": [
        {"id":"root","component":"Column","children":["a","empty","b"]},
        {"id":"a","component":"Text","text":"Before"},
        {"id":"empty","component":"Text","text":""},
        {"id":"b","component":"Text","text":"After"}
      ],
      "rects": {"root":[0,0,320,48],"a":[0,0,320,24],"empty":[0,24,320,0],"b":[0,24,320,24]}
    },
    {
      "name": "right to left",
      "direction": "rtl",
      "components": [
        {"id":"root","component":"Row","children":["a","b","c"],"justify":"spaceBetween"},
        {"id":"a","component":"Text","text":"One"},
        {"id":"b","component":"Column","children":["b1","b2"],"align":"start"},
        {"id":"b1","component":"Text","text":"Two"},
        {"id":"b2","component":"Text","text":"Three"},
        {"id":"c","component":"Text","text":"Four"}
      ],
      "rects": {"root":[0,0,320,48],"a":[271.98,0,48.02,48],"b":[127.98,0,80.02,48],"b1":[159.98,0,48.02,24],"b2":[127.98,24,80.02,24],"c":[0,0,64.02,48]}
    },
    {
      "name": "row in a row",
      "components": [
        {"id":"root","component":"Row","children":["inner","c"]},
        {"id":"inner","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"A first long text"},
        {"id":"b","component":"Text","text":"And a second"},
        {"id":"c","component":"Text","text":"The third long text"}
      ],
      "rects": {"root":[0,0,320,96],"inner":[0,0,193.33,96],"a":[0,0,97.33,96],"b":[97.33,0,96,96],"c":[193.33,0,126.67,96]}
    },
    {
      "name": "row, a column in a column gives up width",
      "components": [
        {"id":"root","component":"Row","children":["a","outer"]},
        {"id":"a","component":"Text","text":"A label of the row"},
        {"id":"outer","component":"Column","children":["inner"],"align":"start"},
        {"id":"inner","component":"Column","children":["b","c"]},
        {"id":"b","component":"Text","text":"A text as wide as the row"},
        {"id":"c","component":"Text","text":"Another"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,133.95,96],"outer":[133.95,0,186.05,96],"inner":[133.95,0,186.05,96],"b":[133.95,0,186.05,72],"c":[133.95,72,186.05,24]}
    },
    {
      "name": "row, the longest words fit exactly",
      "components": [
        {"id":"root","component":"Row","children":["a","b"]},
        {"id":"a","component":"Text","text":"Exact","variant":"h1"},
        {"id":"b","component":"Text","text":"It fits completely so"}
      ],
      "rects": {"root":[0,0,320,72],"a":[0,0,160.02,72],"b":[160.02,0,160,72]}
    },
    {
      "name": "column in a taller row, justify center",
      "components": [
        {"id":"root","component":"Row","children":["a","tall"]},
        {"id":"a","component":"Column","children":["a1","a2"],"justify":"center"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3","t4"]},
        {"id":"t1","component":"Text","text":"First"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"},
        {"id":"t4","component":"Text","text":"Fourth"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,48.02,96],"a1":[0,24,48.02,24],"a2":[0,48,48.02,24],"tall":[48.02,0,96.02,96],"t1":[48.02,0,96.02,24],"t2":[48.02,24,96.02,24],"t3":[48.02,48,96.02,24],"t4":[48.02,72,96.02,24]}
    },
    {
      "name": "column in a taller row, justify end",
      "components": [
        {"id":"root","component":"Row","children":["a","tall"]},
        {"id":"a","component":"Column","children":["a1","a2"],"justify":"end"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3","t4"]},
        {"id":"t1","component":"Text","text":"First"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"},
        {"id":"t4","component":"Text","text":"Fourth"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,48.02,96],"a1":[0,48,48.02,24],"a2":[0,72,48.02,24],"tall":[48.02,0,96.02,96],"t1":[48.02,0,96.02,24],"t2":[48.02,24,96.02,24],"t3":[48.02,48,96.02,24],"t4":[48.02,72,96.02,24]}
    },
    {
      "name": "column in a taller row, justify spaceBetween",
      "components": [
        {"id":"root","component":"Row","children":["a","tall"]},
        {"id":"a","component":"Column","children":["a1","a2"],"justify":"spaceBetween"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3","t4"]},
        {"id":"t1","component":"Text","text":"First"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"},
        {"id":"t4","component":"Text","text":"Fourth"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,48.02,96],"a1":[0,0,48.02,24],"a2":[0,72,48.02,24],"tall":[48.02,0,96.02,96],"t1":[48.02,0,96.02,24],"t2":[48.02,24,96.02,24],"t3":[48.02,48,96.02,24],"t4":[48.02,72,96.02,24]}
    },
    {
      "name": "column in a taller row, justify spaceAround",
      "components": [
        {"id":"root","component":"Row","children":["a","tall"]},
        {"id":"a","component":"Column","children":["a1","a2"],"justify":"spaceAround"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3","t4"]},
        {"id":"t1","component":"Text","text":"First"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"},
        {"id":"t4","component":"Text","text":"Fourth"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,48.02,96],"a1":[0,12,48.02,24],"a2":[0,60,48.02,24],"tall":[48.02,0,96.02,96],"t1":[48.02,0,96.02,24],"t2":[48.02,24,96.02,24],"t3":[48.02,48,96.02,24],"t4":[48.02,72,96.02,24]}
    },
    {
      "name": "column in a taller row, justify spaceEvenly",
      "components": [
        {"id":"root","component":"Row","children":["a","tall"]},
        {"id":"a","component":"Column","children":["a1","a2"],"justify":"spaceEvenly"},
        {"id":"a1","component":"Text","text":"One"},
        {"id":"a2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3","t4"]},
        {"id":"t1","component":"Text","text":"First"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"},
        {"id":"t4","component":"Text","text":"Fourth"}
      ],
      "rects": {"root":[0,0,320,96],"a":[0,0,48.02,96],"a1":[0,16,48.02,24],"a2":[0,56,48.02,24],"tall":[48.02,0,96.02,96],"t1":[48.02,0,96.02,24],"t2":[48.02,24,96.02,24],"t3":[48.02,48,96.02,24],"t4":[48.02,72,96.02,24]}
    },
    {
      "name": "card in a taller row does not stretch its column",
      "components": [
        {"id":"root","component":"Row","children":["box","tall"]},
        {"id":"box","component":"Card","child":"inner"},
        {"id":"inner","component":"Column","children":["i1","i2"],"justify":"end"},
        {"id":"i1","component":"Text","text":"One"},
        {"id":"i2","component":"Text","text":"Two"},
        {"id":"tall","component":"Column","children":["t1","t2","t3"]},
        {"id":"t1","component":"Text","text":"Title","variant":"h1"},
        {"id":"t2","component":"Text","text":"Second"},
        {"id":"t3","component":"Text","text":"Third"}
      ],
      "rects": {"root":[0,0,320,96],"box":[0,0,48.02,96],"inner":[0,0,48.02,48],"i1":[0,0,48.02,24],"i2":[0,24,48.02,24],"tall":[48.02,0,160.02,96],"t1":[48.02,0,160.02,48],"t2":[48.02,48,160.02,24],"t3":[48.02,72,160.02,24]}
    },
    {
      "name": "twelve nested columns and rows",
      "components": [
        {"id":"root","component":"Column","children":["s0","n1"]},
        {"id":"s0","component":"Text","text":"0"},
        {"id":"n1","component":"Row","children":["s1","n2"]},
        {"id":"s1","component":"Text","text":"1"},
        {"id":"n2","component":"Column","children":["s2","n3"]},
        {"id":"s2","component":"Text","text":"2"},
        {"id":"n3","component":"Row","children":["s3","n4"]},
        {"id":"s3","component":"Text","text":"3"},
        {"id":"n4","component":"Column","children":["s4","n5"]},
        {"id":"s4","component":"Text","text":"4"},
        {"id":"n5","component":"Row","children":["s5","n6"]},
        {"id":"s5","component":"Text","text":"5"},
        {"id":"n6","component":"Column","children":["s6","n7"]},
        {"id":"s6","component":"Text","text":"6"},
        {"id":"n7","component":"Row","children":["s7","n8"]},
        {"id":"s7","component":"Text","text":"7"},
        {"id":"n8","component":"Column","children":["s8","n9"]},
        {"id":"s8","component":"Text","text":"8"},
        {"id":"n9","component":"Row","children":["s9","n10"]},
        {"id":"s9","component":"Text","text":"9"},
        {"id":"n10","component":"Column","children":["s10","n11"]},
        {"id":"s10","component":"Text","text":"10"},
        {"id":"n11","component":"Row","children":["s11","leaf"]},
        {"id":"s11","component":"Text","text":"11"},
        {"id":"leaf","component":"Text","text":"Deep"}
      ],
      "rects": {"root":[0,0,320,168],"s0":[0,0,320,24],"n1":[0,24,320,144],"s1":[0,24,16.02,144],"n2":[16.02,24,160.09,144],"s2":[16.02,24,160.09,24],"n3":[16.02,48,160.09,120],"s3":[16.02,48,16.02,120],"n4":[32.03,48,144.08,120],"s4":[32.03,48,144.08,24],"n5":[32.03,72,144.08,96],"s5":[32.03,72,16.02,96],"n6":[48.05,72,128.06,96],"s6":[48.05,72,128.06,24],"n7":[48.05,96,128.06,72],"s7":[48.05,96,16.02,72],"n8":[64.06,96,112.05,72],"s8":[64.06,96,112.05,24],"n9":[64.06,120,112.05,48],"s9":[64.06,120,16.02,48],"n10":[80.08,120,96.03,48],"s10":[80.08,120,96.03,24],"n11":[80.08,144,96.03,24],"s11":[80.08,144,32.02,24],"leaf":[112.09,144,64.02,24]}
    }
  ]
}''';
