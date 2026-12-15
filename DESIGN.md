# Macorant design

Macorant uses a black and white interface with oversized type, square corners, and generous space. Menus should feel like part of the game. Let the navigation, player roster, or current task determine where the eye goes.

## Design tokens

The shared values live in [design-tokens.css](app/site/local/design-tokens.css). Use these variables when styling another surface.

| Token | Use |
| --- | --- |
| `--mac-black`, `--mac-white` | Black surfaces, white text and icons, and inverted primary actions |
| `--mac-secondary` | White at 72% for supporting text |
| `--mac-line` | White at 24% for understated 1px dividers |
| `--mac-display` | Heavy, condensed uppercase headings and primary navigation |
| `--mac-body`, `--mac-mono` | Readable labels and copy, with monospace and tabular numerals for timers, scores, and counts |
| `--mac-edge`, `--mac-control` | Responsive page gutters (24–96px) and control height (42–54px) |
| `--mac-speed` | Short UI transitions (140ms ease-out) |

Use square corners throughout. Keep UI surfaces, icons, borders, inputs, and status indicators black or white. Use white opacity for hierarchy and disabled states. Avoid gradients, shadows, and tinted panels.

## Controls and states

Give the primary action a solid white fill and bold black text. Use black surfaces, white labels, and thin borders for secondary controls. Leave prominent navigation links unboxed where space allows.

Use inversion or underlining for hover and selection. Keep keyboard focus visible in either color treatment. Pair connection, ready, and disabled states with text or icons so their meaning remains clear without color. Respect reduced motion preferences when adding transitions.

## Screen layouts

- **Main menu:** Fill the viewport. Give the existing navigation the largest type and move utilities toward the edges. Leave room around the menu. Keep all existing actions reachable across desktop window sizes.
- **Multiplayer lobby:** Lead with the screen heading and existing navigation. Give players spacious rows with their existing avatars and details. Separate teams by position and headings. Keep configuration and secondary controls near the information they affect, with the existing primary action easy to find.
- **Multiplayer loading:** Show the selected map's existing image at low opacity over black. Keep its original color and make the existing loading information easy to read.
- **Other multiplayer screens:** Carry the same hierarchy through room setup, in-match room information, and results. Keep the room roster panel compact during a match so the native gameplay HUD stays prominent.
- **Trainer, workshops, settings, and Studio:** Use the same typography and controls. Keep existing navigation and workflows intact. Allow dense lists and editors to scroll inside their own content areas where needed.

Main menu and lobby layouts should fit without page scrolling. Check smaller desktop windows and larger rosters for clipped controls, missing labels, and overflow.

## Artwork

Reuse the existing Macorant mark, icons, avatars, map thumbnails, and game media. Keep map imagery and weapon skins in their original colors, including backgrounds and previews. Apply monochrome styling to interface controls independently of the artwork. Preserve the native renderer, HUD, and bundled gameplay assets.

## Implementation

Use the shared tokens before adding screen-specific values. The [trainer stylesheet](app/monochrome-trainer.css), [multiplayer styles](app/multiplayer/public/), and [Studio stylesheet](app/studio/studio.css) apply the system to their respective screens. Scope styling to the relevant surface so the gameplay renderer and controls retain their behavior. See [multiplayer documentation](docs/multiplayer.md) for runtime boundaries.
