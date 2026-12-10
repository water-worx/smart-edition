/**
 * S.M.A.R.T web control — command manifest
 * ========================================
 *
 * THIS IS THE ONLY FILE YOU EDIT TO ADD A FEATURE.
 *
 * The relay forwards command strings verbatim, and the LSL bridge
 * injects them verbatim onto link channel 201 — the same channel
 * MASTER's communicate() uses. Neither layer understands the command
 * vocabulary. So anything the in-world Panel can send, the web UI can
 * send, by adding an entry here. No relay redeploy, no script change.
 *
 * Delimiter is `::`, matching every other S.M.A.R.T protocol.
 *
 * Control types
 * -------------
 *   button  { label, cmd }                     one-shot command
 *   grid    { label, count, cmd(i), caption(i) } N buttons from a template
 *   slider  { label, min, max, step, value, cmd(v) }
 *   select  { label, options:[{label,value}], cmd(v) }
 *
 * `cmd` is either a string or a function returning a string.
 *
 * `group` (optional) names the collapsible card a control is listed under;
 * consecutive controls with the same group share one card. Display only.
 *
 * Fountain scoping — `scope` (per control, default "fountain")
 * ---------------------------------------------------------------
 * Not every in-world command has a per-fountain variant. This mirrors
 * exactly how the Panel itself routes things (see MASTER.lsl's fc()
 * vs fl() vs bare communicate()), so a fountain-specific web session
 * sends the same bytes the physical Panel would:
 *
 *   "fountain" (default) — Panel uses fc(): global sends the command
 *                           as-is; fountain-specific inserts the ID
 *                           right after the first "::"
 *                           e.g. "ANIMATE::ON" -> "ANIMATE::1234::ON"
 *   "power"   — Panel's per-fountain power is TOGGLE-only (no explicit
 *               ON/OFF exists below the global level): global sends
 *               the command as-is; fountain-specific always sends
 *               "POWER::<id>::TOGGLE" regardless of which button
 *   "light"   — Panel uses fl(): global sends the command as-is;
 *               fountain-specific wraps as "LIGHT::<id>::<cmd>"
 *   "envelope" — commands with no fountain-ID slot (🧩 AUTO / RANDOM /
 *               STATIC::N): a fountain-specific session wraps them as
 *               "@<10-digit id><cmd>", which CONSOLE unwraps once. Never
 *               use "fountain" for these: it would send "🧩 STATIC::<id>::N",
 *               which CONSOLE reads as pattern number <id> and ignores.
 *   "global"  — no per-fountain variant exists at all (Water sliders,
 *               Hide, Pipe Style all use communicate() directly in
 *               the Panel, even from inside a fountain's own menu);
 *               always sent as-is regardless of session context
 *
 * Show guard — `guard` (per control, optional)
 * ---------------------------------------------------------------
 * CONSOLE.lsl's show_running flag blocks exactly one command while a
 * DANCE show is playing: PIPE_STYLE:: (owner sees "⚠ Stop show first").
 * Nothing else — not shape selection, size, dynamic pipes, or Hide —
 * is gated in-world, so don't add this anywhere else.
 *
 *   "no-show" — refused client-side with a status message instead of
 *               being sent, mirroring the in-world rejection. Based on
 *               this session's own local state.show guess (set from
 *               commands *this* session has sent) — it can't see a
 *               show started elsewhere (another session, or in-world).
 */

export const SECTIONS = [
  {
    id: "power",
    title: "Power",
    top: true, // shown as the On/Off switch in the status strip, not a tab
    controls: [
      // Multi-fountain sync requires explicit ON/OFF, never a toggle —
      // but a single fountain only has a toggle. See "power" scope above.
      { type: "button", label: "On", cmd: "⛲ ON ⛲", tone: "on", scope: "power" },
      { type: "button", label: "Off", cmd: "⛲ OFF ⛲", tone: "off", scope: "power" },
    ],
  },

  {
    id: "shows",
    title: "Shows",
    note: "Turn the fountain on before starting a show.",
    controls: [
      { type: "button", group: "Shows", label: "🎆 Grand Opening", cmd: "DANCE::SHOW::grand" },
      { type: "button", group: "Shows", label: "💕 Romantic", cmd: "DANCE::SHOW::romantic" },
      // "energetic" is the Panel's alias for Moonlight Sonata; SHOW
      // HELPER's parse_show_name() accepts both.
      { type: "button", group: "Shows", label: "🌙 Moonlight", cmd: "DANCE::SHOW::energetic" },
      { type: "button", group: "Shows", label: "💖 Love", cmd: "DANCE::SHOW::love" },
      { type: "button", group: "Shows", label: "🧛 Vampire", cmd: "DANCE::SHOW::vampire" },
      { type: "button", group: "Playback", label: "🔄 Toggle Loop", cmd: "DANCE::LOOP" },
      { type: "button", group: "Playback", label: "⏹ Stop Show", cmd: "DANCE::SHOW::stop", tone: "off" },
      {
        type: "slider",
        group: "Music", label: "Music volume",
        min: 0, max: 1, step: 0.1, value: 0.5,
        format: (v) => `${Math.round(v * 100)}%`,
        cmd: (v) => `DANCE::MUSIC_VOLUME::${v}`,
      },
      { type: "button", group: "Music", label: "🔇 Music Stop", cmd: "DANCE::MUSIC::STOP" },
    ],
  },

  {
    id: "patterns",
    title: "Patterns",
    note: "Tap a pattern to switch the water to it.",
    controls: [
      { type: "button", group: "Mode", label: "🧩 Auto", cmd: "🧩 AUTO", scope: "envelope" },
      { type: "button", group: "Mode", label: "🎲 Random", cmd: "🧩 RANDOM", scope: "envelope" },
      {
        type: "grid",
        group: "Pick a pattern", label: "Pattern",
        count: 26,
        // Public P01..P26 maps to internal 0..25.
        caption: (i) => `P${String(i + 1).padStart(2, "0")}`,
        cmd: (i) => `🧩 STATIC::${i}`,
        scope: "envelope",
      },
    ],
  },

  {
    id: "motion",
    title: "Motion",
    controls: [
      { type: "button", group: "Animate", label: "Animate ON", cmd: "ANIMATE::ON", tone: "on" },
      { type: "button", group: "Animate", label: "Animate OFF", cmd: "ANIMATE::OFF", tone: "off" },
      { type: "button", group: "Animate", label: "Neutral", cmd: "ANIMATE::NEUTRAL" },
      { type: "button", group: "Animate", label: "Hybrid ON", cmd: "ANIMATE::HYBRID::ON" },
      { type: "button", group: "Animate", label: "Hybrid OFF", cmd: "ANIMATE::HYBRID::OFF" },
      {
        type: "slider",
        group: "Tuning", label: "Animate speed",
        min: 0.25, max: 4, step: 0.25, value: 1,
        format: (v) => `${v}×`,
        cmd: (v) => `ANIMATE::SPEED::${v}`,
      },
      // How far the pipes lean. ANIMATE clamps to 0.1-3.0 and pushes the
      // value to both ANIMATE HELPER scripts via CONFIG::, which is what
      // actually scales patterns 21-46.
      {
        type: "slider",
        group: "Tuning", label: "Tilt intensity",
        min: 0.1, max: 3, step: 0.1, value: 1,
        format: (v) => `${v}×`,
        cmd: (v) => `ANIMATE::TILT_MULT::${v}`,
      },
      {
        type: "slider",
        group: "Tuning", label: "Cycle time",
        min: 0.5, max: 10, step: 0.5, value: 2,
        format: (v) => `${v}s`,
        cmd: (v) => `SPEED::${v}`,
      },
    ],
  },

  {
    id: "lights",
    title: "Lights",
    controls: [
      { type: "button", group: "Effects", label: "🔴🟢🔵 RGB", cmd: "RGB", scope: "light" },
      { type: "button", group: "Effects", label: "🌈 Rainbow", cmd: "RAINBOW", scope: "light" },
      { type: "button", group: "Effects", label: "🎨 Multi", cmd: "MULTI", scope: "light" },
      {
        type: "grid",
        group: "Themes", label: "Theme",
        count: 10,
        caption: (i) => ["Neon", "Xmas", "Cute", "Love", "Snow", "Sky", "Sunset", "Gold", "Forest", "Blood"][i],
        cmd: (i) => ["NEON", "XMAS", "CUTE", "LOVE", "SNOW", "SKY", "SUNSET", "GOLD", "FOREST", "BLOOD"][i],
        scope: "light",
      },
      // Palette colors: category selector + a 6-color grid for whichever
      // category is picked. Commands are the exact button text (with
      // emoji) the Panel itself sends via fl(msg) — see get_palette() in
      // MASTER HELPER.lsl for the source of truth on these 8x6 colors.
      {
        type: "palette",
        group: "Colours", label: "Palette",
        scope: "light",
        categories: [
          { name: "🔴 Reds", colors: ["🟥 RED", "🟥 CRIMSON", "🟥 DK-RED", "🟥 INDIANRED", "🟥 ORANGERED", "🟥 CORAL"] },
          { name: "🟠 Oranges", colors: ["🟧 ORANGE", "🟧 DK-ORANGE", "🟧 SALMON", "🟧 PEACH", "🟧 AMBER", "🟧 BROWN"] },
          { name: "🟡 Yellows", colors: ["🟨 YELLOW", "🟨 GOLD", "🟨 LT-YELLOW", "🟨 GOLDENROD", "🟨 GR-YELLOW", "🟨 LEMON"] },
          { name: "🟢 Greens", colors: ["🟩 GREEN", "🟩 LIMEGREEN", "🟩 LT-GREEN", "🟩 DK-GREEN", "🟩 FT-GREEN", "🟩 EMERALD"] },
          { name: "🔵 Blues", colors: ["🟦 BLUE", "🟦 SKYBLUE", "🟦 DK-BLUE", "🟦 TEAL", "🟦 CYAN", "🟦 AZURE"] },
          { name: "💖 Pinks", colors: ["🟪 PINK", "🟪 HOTPINK", "🟪 LT-PINK", "🟪 DK-PINK", "🟪 ROSE", "🟪 FUCHSIA"] },
          { name: "🟣 Violets", colors: ["🟪 VIOLET", "🟪 PURPLE", "🟪 LAVENDER", "🟪 PLUM", "🟪 ORCHID", "🟪 INDIGO"] },
          { name: "⬜ Grays", colors: ["⬜ WHITE", "⬜ SILVER", "⬜ GRAY", "⬜ DK-GRAY", "⬜ LT-GREY", "⬜ BLACK"] },
        ],
      },
    ],
  },

  {
    id: "shapes",
    title: "Shapes",
    note: "Shapes apply to the fountain chosen under Control at the top (All fountains changes every one).",
    controls: [
      {
        type: "grid",
        group: "Pick a shape", label: "Shape",
        count: 13,
        caption: (i) => ["Line", "Circle", "Arc", "Wave", "S-Curve", "V-Form", "Fan", "Oval", "Diamond", "Horseshoe", "Teardrop", "Eye", "Heart"][i],
        cmd: (i) => `SHAPE::${["LINE", "CIRCLE", "ARC", "WAVE", "SPLINE", "V-SHAPE", "FAN", "OVAL", "DIAMOND", "HORSESHOE", "TEARDROP", "LENS", "HEART"][i]}::2.0`,
      },
      { type: "button", group: "Size & position", label: "➕ Bigger", cmd: "SHAPE::SCALE::+" },
      { type: "button", group: "Size & position", label: "➖ Smaller", cmd: "SHAPE::SCALE::-" },
      { type: "button", group: "Size & position", label: "⬆ Raise", cmd: "SHAPE::OFFSET::+" },
      { type: "button", group: "Size & position", label: "⬇ Lower", cmd: "SHAPE::OFFSET::-" },
      { type: "button", group: "Size & position", label: "↩ Restore", cmd: "SHAPE::RESTORE", tone: "warn" },
      { type: "button", group: "Pipes", label: "🔗 Dynamic ON", cmd: "SHAPE::DYNAMIC::ON" },
      { type: "button", group: "Pipes", label: "🔗 Dynamic OFF", cmd: "SHAPE::DYNAMIC::OFF" },
      { type: "button", group: "Pipes", label: "➕ Add pipe", cmd: "SHAPE::PIPES::ADD" },
      { type: "button", group: "Pipes", label: "➖ Remove pipe", cmd: "SHAPE::PIPES::REMOVE" },
    ],
  },

  {
    id: "settings",
    title: "Settings",
    note: "These always change every fountain, whatever is selected under Control. Stop any running show before changing Pipe Style.",
    controls: [
      {
        type: "slider",
        group: "Water", label: "Height",
        min: 1, max: 10, step: 1, value: 5,
        format: (v) => `${v}`,
        cmd: (v) => `📊 ${v}`,
        scope: "global",
      },
      {
        type: "slider",
        group: "Water", label: "Spray thickness",
        min: 1, max: 9, step: 1, value: 3,
        format: (v) => `${v}`,
        cmd: (v) => `💧 SPRAY::${v}`,
        scope: "global",
      },
      { type: "button", group: "Effects", label: "🌟 Glow", cmd: "🌟 GLOW", scope: "global" },
      { type: "button", group: "Effects", label: "🌀 Wind", cmd: "🌀 WIND", scope: "global" },
      { type: "button", group: "Effects", label: "🔔 Sound", cmd: "🔔 SOUND", scope: "global" },
      // Pipe Style is the one command CONSOLE.lsl actually refuses while
      // a DANCE show is running ("⚠ Stop show first"). Nothing else in
      // Shapes/Settings is gated — see `guard` docs above.
      { type: "button", group: "Pipe style", label: "📏 Tall pipes", cmd: "PIPE_STYLE::TALL", scope: "global", guard: "no-show" },
      { type: "button", group: "Pipe style", label: "⚫ Round pipes", cmd: "PIPE_STYLE::ROUND", scope: "global", guard: "no-show" },
      { type: "button", group: "Pipe style", label: "🔲 Square pipes", cmd: "PIPE_STYLE::CUBE", scope: "global", guard: "no-show" },
      { type: "button", group: "Visibility", label: "👻 Hide pipes", cmd: "👻 HIDE::PIPES", scope: "global" },
      { type: "button", group: "Visibility", label: "👻 Hide base", cmd: "👻 HIDE::BASE", scope: "global" },
      { type: "button", group: "Visibility", label: "👻 Hide/show all", cmd: "👻 HIDE::ALL", scope: "global" },
      { type: "button", group: "Maintenance", label: "Reset fountains", cmd: "🔥 RESET", tone: "warn", scope: "global" },
    ],
  },
];
