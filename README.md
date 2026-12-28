# Thermostrip

Flat climate controls for Home Assistant tile cards. Instead of a round dial, you get a title row, a flat target slider, colour-coded mode and fan buttons, and zone switches, all inside a normal tile card.

![Thermostrip in dark mode](images/dark.png)
![Thermostrip in light mode](images/light.png)

There are two ways to use it:

- **The Thermostrip card** (`custom:thermostrip-card`): everything in one card, with one editor that has a section for each part. It also adds a coloured edge while the unit is running and can collapse to just the title and modes while it's off. Start here.
- **Tile card features**: each part on its own, inside a normal tile card, for mixing with other features.

## The card

```yaml
type: custom:thermostrip-card
entity: climate.living_room
collapse_when_off: true   # hide the slider, fan and zones while off
accent: edge              # edge, tint or none
header:
  title: Living Room
  show_icon: true         # uses the room's area icon unless you pick one
  alert: true             # colour the room temperature when it's far from the target
  alert_threshold: 5
  alert_above_colour: [255, 106, 31]
  alert_below_colour: [43, 154, 249]
status:
  show: false
slider:
  min: 18
  max: 28
fan:
  show: true
zones:
  zones: [switch.zone_downstairs, switch.zone_upstairs]
```

Pressed buttons are outlined until the unit confirms the change, and the status line says what is being set. If the change fails, or nothing comes back within 30 seconds, the button is marked in red and the card goes back to what the unit reports.

Each part (`header`, `status`, `slider`, `modes`, `fan`, `preset`, `swing`, `zones`) takes `show: false` to leave it out, plus the same options as the matching tile feature below. `status`, `preset` and `swing` are left out until you set `show: true`.

### Width

The cards adapt to the space they get. At double width the climate card puts modes and fan speeds on one row, and the floor plan puts its 24-hour bars beside the plan. On a phone the floor plan's floors stack. When a card is too narrow for a button's icon and label side by side, the label goes under the icon.

In a sections view a card is only as wide as its section, so set the section's width to 2 columns (edit the section, **Width**) and the card's to full. Home Assistant drops it back to one column on small screens.

## Features

| Type | What it does |
|---|---|
| `custom:thermostrip-header` | Title on the left, room temperature on the right. Can show the status in the middle. Long-press opens the full climate dialog. Can hide the tile's own icon and name. |
| `custom:thermostrip-slider` | Target temperature on a flat bar between a minimum and maximum you choose, with − and + buttons. Drag or nudge; changes are sent when you let go. |
| `custom:thermostrip-status` | A line like "Cooling to 24° · Med fan", coloured by mode. Can hide itself while idle. |
| `custom:thermostrip-modes` | Colour-coded mode buttons (Off, Auto, Cool, Heat, Dry, Fan) with labels. Pick and order the modes. Or a dropdown. |
| `custom:thermostrip-fan` | Fan speed buttons: a spinning fan, the label, and speed bars. Silence and Quiet get a moon. Or a dropdown. |
| `custom:thermostrip-preset` | Presets such as Eco and Boost, for units that have them. |
| `custom:thermostrip-swing` | Swing (vane) positions, for units that have them. |
| `custom:thermostrip-zones` | Zone switches as buttons with a coloured outline. Pulses amber if the unit is on but every zone is off. |

Colours follow the current mode: blue for cool, orange for heat, purple for auto, amber for dry, teal for fan. The slider's fill is lighter in light mode so the number stays readable. Animations respect "reduce motion".

## Install

### HACS

1. In HACS, open the menu and choose **Custom repositories**.
2. Add `https://github.com/BeauGiles/ha-thermostrip` with the type **Dashboard**.
3. Install **Thermostrip** and refresh your browser.

### Manual

1. Download `thermostrip.js` from the latest release and put it in `/config/www/`.
2. In **Settings > Dashboards > Resources**, add `/local/thermostrip.js` as a **JavaScript module**.
3. Refresh your browser.

## Example

```yaml
type: tile
entity: climate.living_room
grid_options:
  columns: full
  rows: auto
features_position: bottom
features:
  - type: custom:thermostrip-header
    title: Living Room
    status: center
  - type: custom:thermostrip-slider
    min: 18
    max: 28
    readout: "off"
  - type: custom:thermostrip-modes
    hvac_modes: [off, heat_cool, cool, heat, dry, fan_only]
  - type: custom:thermostrip-fan
  - type: custom:thermostrip-zones
    zones: [switch.zone_downstairs, switch.zone_upstairs]
    labels:
      switch.zone_downstairs: Downstairs
      switch.zone_upstairs: Upstairs
```

In a sections view, set the card's height to **auto** (`rows: auto`) so the tile grows to fit its features.

To stop taps in the gaps between rows opening the climate dialog, turn off the tile's own tap (the title row's long-press still opens it):

```yaml
tap_action:
  action: none
hold_action:
  action: none
icon_tap_action:
  action: none
```

## Options

All features take `size` (`small`, `medium` or `large`), which scales text, icons and button heights.

### thermostrip-header

| Option | Default | |
|---|---|---|
| `title` | entity name | Text on the left |
| `show_temp` | `true` | Room temperature on the right |
| `status` | `none` | `center` puts the status line in the middle |
| `hide_header` | `true` | Hide the tile's own icon and name |
| `show_icon`, `icon` | `false` | An icon before the title; empty uses the room's area icon |
| `alert` | `false` | Colour the room temperature when it's `alert_threshold` degrees from the target |
| `alert_above_colour`, `alert_below_colour` | orange, blue | Colours for warmer and cooler |

### thermostrip-slider

| Option | Default | |
|---|---|---|
| `min`, `max` | `18`, `28` | Ends of the scale. The target also stays within the unit's own limits |
| `readout` | `both` | Big numbers above the bar: `both`, `room`, or `off` |
| `title` | | Title beside the readout (use the header feature instead for more control) |
| `show_action` | `true` | Show "Cooling", "Idle" and the arrow in the readout |
| `show_buttons` | `true` | − and + buttons |
| `show_current` | `true` | Mark the room temperature on the bar |
| `show_progress` | `true` | Shade the gap between room and target |
| `flow` | `true` | Animate the gap towards the target while running |
| `show_scale` | `true` | Ticks and end labels |
| `show_reached` | `true` | A tick when the unit is idle and the room is within 1° of the target |
| `hide_no_target` | `true` | Hide the bar and target in fan and dry modes, which have no target temperature |
| `bar_strength` | `auto` | `auto` (follows light or dark theme), `soft`, `medium`, `solid` |
| `hide_header` | `false` | Hide the tile's own icon and name |
| `animate` | `true` | |

### thermostrip-status

| Option | Default | |
|---|---|---|
| `show_when` | `running` | `running`, `on`, or `always` |
| `align` | `left` | `left`, `center`, `right` |
| `show_target` | `true` | Include "to 24°" |
| `show_fan` | `true` | Include the fan speed |
| `colour` | `true` | Colour by mode, with a mode icon |

### thermostrip-modes, thermostrip-fan, thermostrip-preset and thermostrip-swing

| Option | Default | |
|---|---|---|
| `hvac_modes` / `fan_modes` / `preset_modes` / `swing_modes` | all | Which to show, in order |
| `style` | `icons` | `icons` or `dropdown` |
| `show_labels` | `true` | Labels go under the icon when there are more than five buttons (three for presets and swing) |
| `labels` | | Rename any of them, for example `labels: {Mid: Medium}` |
| `animate` | `true` | |

### thermostrip-zones

| Option | Default | |
|---|---|---|
| `zones` | | Switches (or other on/off entities) to show |
| `style` | `outline` | `outline` or `filled` |
| `labels` | | Rename by entity ID |
| `icons` | | Icon by entity ID |
| `show_labels` | `true` | |
| `animate` | `true` | |

## Floor plan heat map

`custom:thermostrip-floorplan` draws each room as a rectangle, tinted from blue to red by its temperature, marks the hottest room and shows outside for comparison. Tap a room for its history. Trace `rect: [x, y, width, height]` off your floor plan in any units (pixels of the plan image work well); all floors share one scale. The editor uses Home Assistant's words: each entry under `levels` is a floor, and each of its `rooms` is an area.

```yaml
type: custom:thermostrip-floorplan
title: House temperatures
outside: sensor.outdoor_temperature
min: 18          # colour scale
max: 34
levels:
  - name: Downstairs
    rooms:
      - name: Living
        entity: sensor.living_temperature
        rect: [240, 460, 165, 315]
      - name: Alfresco
        entity: sensor.alfresco_temperature
        hottest: false   # never counted as the hottest room
        rect: [60, 295, 175, 315]
      - name: Entry      # no entity: drawn grey for context
        rect: [405, 490, 110, 285]
  - name: Upstairs
    rooms:
      - name: Media
        entity: [sensor.media_temperature, sensor.ac_inlet_temperature]  # first one that has a reading
        rect: [695, 450, 165, 165]
```

Everything can be set in the visual editor, and the preview updates as you go:

- **Move and resize**: drag an area to move it, or select it and drag a corner. Edges snap to the other areas on that floor. On a phone, tap an area first, then drag it. With a keyboard, use the arrow keys, and Shift with them to resize.
- **Edit an area**: tap it on the plan to open its settings right underneath, including exact position numbers.
- **Add an area**: pick one from Home Assistant to fill in its name, temperature and humidity sensors and any AC in it, or start with an empty one.
- **Floors**: each floor has its own tab. **Floor settings** has its name, and **Area list** shows every area on it for reordering or removing.
- **Undo** steps back through your changes.

More floor plan options:

| Option | Default | What it does |
|---|---|---|
| `view` | `plan` | `both` adds a bar for each room: its low and high over the last 24 hours, with a marker for now. `list` shows the rooms as a plain list, with a colour dot, humidity beside the temperature, and what the AC and windows are doing. `plan_list` puts that list with the plan. With `bars` or `list`, rooms need no `rect` |
| `bars_sort` | `hottest` | Order of the bars or list: `hottest`, `coolest`, or `manual` for the order the rooms are listed in. Outside is always last |
| `bars_group` | `false` | Groups the bars or list by floor, under the floor's name |
| `bars_outside` | `true` | `false` leaves outside out of the bars or list |
| floor or room `bars` | `true` | `false` leaves that floor or room out of the bars or list, but keeps it on the plan |
| `show_updated` | `never` | In the list, when each room last updated, under its name: `always`, or `offline` for only the rooms that are offline or have an old reading. "Updated" is when the reading last changed |
| `text_size` | `medium` | Room names and readings: `medium`, `large` or `extra_large`. Bigger text shrinks to fit small rooms, and long names wrap |
| room `humidity` | | Humidity sensor; adds a Temperature / Humidity switch |
| room `climate` | | AC serving the room: an entity, or `{entity, zone}` to count it only while that zone switch is on. Shows a mode-coloured marker while it runs |
| room `windows` | | Window or door sensors. An open one is marked on the plan, in amber while that room's AC is running, and the heading names the room |
| `show_timeline` | `false` | A slider under the plan to look back over 24 hours. AC and window marks only show for now. It returns to now after two minutes |
| `outside_humidity` | | Outside humidity for the humidity view |
| `min`, `max` | `18`, `34` | Temperature colour scale |
| `humidity_min`, `humidity_max` | `20`, `70` | Humidity colour scale |
| `scale` | `fixed` | `auto` moves both scales with the house: from `scale_margin` below the coldest room to `scale_margin` above the hottest, in whole degrees. The same temperature can then change colour during the day |
| `scale_margin` | `5` | Margin at each end when `scale` is `auto`, in degrees or % |
| `show_trend` | `true` | ↑ or ↓ when a reading has moved `trend_threshold` (0.3°) or `humidity_trend_threshold` (2%) over `trend_minutes` (30) |
| `stale_minutes` | `120` | Fade a reading that hasn't changed for this long, and show its age. A very steady sensor can fade too; `0` turns it off |
| `mark_hottest` | `true` | Outline the hottest (or most humid) area. The "Hottest" line at the top stays either way |
| `strength` | `55` | How strong the colours are, in % |
| `show_ac` | `true` | AC markers |
| `tap` | `auto` | Tap opens the sensor's history, or the AC's controls when the reading comes from the AC itself or the room has no sensor. Hold opens the other one. `sensor` or `climate` always opens that one first |

## Fan speeds with Auto variants

Some units (Daikin ducted, for example) offer `Low/Auto`, `Mid/Auto` and `High/Auto` as well as `Low`, `Mid`, `High` and `Auto`. Thermostrip shows these as one row, `Auto · Low · Med · High`, like a unit without them:

- **Auto** is full Auto.
- **Tap a speed** for its Auto version (`High/Auto`); the button shows a small "A".
- **Hold a speed** for the fixed speed (`High`).

`speed_default: fixed` swaps tap and hold. `pair_auto: false` shows every mode as its own button.

## Development

`thermostrip.js` is the whole card, with no build step. `npm install` once, then `npm test` runs the tests in `test/`.

## Licence

MIT
