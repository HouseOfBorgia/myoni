# Assets in app/ui

- `private-texture.png`: the diagonal-line texture laid over the toolbar in
  private mode, from Atlantic (sailfish-browser, Jolla Ltd. and
  contributors), `apps/browser/qml/pages/components/graphic-diagonal-line-texture.png`,
  under the Mozilla Public License 2.0.

The icons, colours, fonts and wallpaper are not copied: Myoni reads them
from the phone's Sailfish theme when it starts (`app/main/theme.js`). So is
the grain texture: Silica's glass lights (a TextSwitch's, the back
indicator's) are made from the phone's own copy at start (`glass()`), from
core and grain curves measured on the phone.

- The pin icon (`ICONS.pin` in `bar.js`): Tabler Icons' `pin` (outline,
  version 1.16, tabler/tabler-icons `icons/outline/pin.svg`), under the MIT
  License:

    MIT License

    Copyright (c) 2020-2026 Paweł Kuna

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
