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
