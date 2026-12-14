export const moveFixtureBytes = {
  source: '\uFEFF---\r\ntitle: Source\r\n---\r\n😀 [[from.md| self ]] [self](from.md#part)\r\n',
  moved: '\uFEFF---\r\ntitle: Source\r\n---\r\n😀 [[to.md| self ]] [self](to.md#part)\r\n',
  backA: 'first [[from.md|  label ]] then [[from.md#Heading]] [inline](from.md#part)\r\n',
  movedA: 'first [[to.md|  label ]] then [[from.md#Heading]] [inline](to.md#part)\r\n',
  backB: '😀 [[from.md|another label]] and [[from.md]]\n',
  movedB: '😀 [[to.md|another label]] and [[to.md]]\n',
  relativeSource:
    '![asset](asset.bin) [peer](../ref.md) [asset][]\r\n\r\n[asset]: <asset.bin?raw=1#part> "asset title"\r\n',
  relativeMoved:
    '![asset](../old/asset.bin) [peer](../ref.md) [asset][]\r\n\r\n[asset]: <../old/asset.bin?raw=1#part> "asset title"\r\n',
  relativeBacklink:
    '[note](old/note.md#part) [full][note] [note][] [note]\n\n[note]: old/note.md?raw=1#part "note title"\n',
  relativeMovedBacklink:
    '[note](new/note.md#part) [full][note] [note][] [note]\n\n[note]: new/note.md?raw=1#part "note title"\n',
  asset: 'synthetic asset bytes remain unchanged',
} as const
