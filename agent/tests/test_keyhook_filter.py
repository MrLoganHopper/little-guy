"""The tap-vs-hold filter behind push-to-talk (pure logic, runs on any OS).

Scenario names follow TEST_PLAN.md K-1..K-6 and STATE_MACHINE.md section 3.
"""
import keyhook as kh
from keyhook import Config, Context, KeyEvent, KeyFilter

L, O, ESC, SHIFT = 0x4C, 0x4F, 0x1B, 0xA0


def down(vk, t, scan=0x26, injected=False):
    return KeyEvent(vk, scan, True, t, injected)


def up(vk, t, scan=0x26, injected=False):
    return KeyEvent(vk, scan, False, t, injected)


CTX = Context()


def test_tap_gives_the_letter_back():
    f = KeyFilter()
    d = f.on_key(down(L, 1000), CTX)
    assert d.swallow and d.start_timer == ("hold", 300)
    d = f.on_key(up(L, 1090), CTX)
    assert d.swallow and d.stop_timers
    assert [(s.vk, s.down) for s in d.inject] == [(L, True), (L, False)]
    assert d.inject[0].scan == 0x26
    assert f.state == kh.IDLE and not d.emit


def test_hold_starts_and_release_ends_push_to_talk():
    f = KeyFilter()
    f.on_key(down(L, 1000), Context(fg_process="explorer.exe"))
    d = f.on_timer("hold", 1300)
    assert d.emit[0]["type"] == "ptt_down" and d.emit[0]["ctx"]["fgProcess"] == "explorer.exe"
    assert d.start_timer == ("max", 60000)
    for t in (1350, 1400, 1450):  # auto-repeat while held
        r = f.on_key(down(L, t), CTX)
        assert r.swallow and not r.inject
    d = f.on_key(up(L, 2500), CTX)
    assert d.swallow and d.emit == [{"type": "ptt_up", "t": 2500}] and not d.inject


def test_rollover_keeps_typing_order():
    f = KeyFilter()
    f.on_key(down(L, 1000), CTX)
    d = f.on_key(KeyEvent(O, 0x18, True, 1040), CTX)  # "o" pressed before "l" was released
    assert d.swallow and d.stop_timers
    assert [(s.vk, s.down) for s in d.inject] == [(L, True), (L, False), (O, True)]
    assert f.state == kh.SWALLOW
    assert f.on_key(up(L, 1060), CTX).swallow  # the physical L-up is eaten
    assert not f.on_key(KeyEvent(O, 0x18, False, 1080), CTX).swallow  # O-up passes normally
    assert f.state == kh.IDLE


def test_fast_typing_passes_straight_through():
    f = KeyFilter()
    f.on_key(down(0x41, 1000), CTX)  # "a"
    d = f.on_key(down(L, 1100), CTX)  # "l" 100 ms later: inside the burst gate
    assert not d.swallow and not d.start_timer
    assert not f.on_key(up(L, 1150), CTX).swallow


def test_modified_letter_is_untouched():
    f = KeyFilter()
    f.on_key(down(SHIFT, 1000), CTX)
    d = f.on_key(down(L, 2000), CTX)
    assert not d.swallow
    f.on_key(up(L, 2050), CTX)
    f.on_key(up(SHIFT, 2100), CTX)
    assert f.on_key(down(L, 5000), CTX).swallow  # Shift released: back to normal


def test_escape_cancels_only_while_listening():
    f = KeyFilter()
    assert not f.on_key(down(ESC, 1000), CTX).swallow  # not listening: Esc is the app's
    f.on_key(up(ESC, 1010), CTX)
    f.on_key(down(L, 3000), CTX)
    f.on_timer("hold", 3300)
    d = f.on_key(down(ESC, 3500), CTX)
    assert d.swallow and d.emit[0]["reason"] == "escape"
    assert f.on_key(up(ESC, 3550), CTX).swallow
    assert f.on_key(up(L, 3600), CTX).swallow and f.state == kh.IDLE


def test_injected_keys_are_never_touched():
    f = KeyFilter()
    d = f.on_key(down(L, 1000, injected=True), CTX)
    assert not d.swallow and f.state == kh.IDLE


def test_blocked_own_window_paused_and_disabled_contexts_pass():
    for ctx in (Context(blocked=True), Context(own_window=True)):
        assert not KeyFilter().on_key(down(L, 5000), ctx).swallow
    f = KeyFilter()
    f.paused.add("confirm")
    assert not f.on_key(down(L, 5000), CTX).swallow
    f = KeyFilter(Config(enabled=False))
    assert not f.on_key(down(L, 5000), CTX).swallow


def test_text_fields_use_the_longer_threshold_or_none():
    d = KeyFilter().on_key(down(L, 5000), Context(typing=True))
    assert d.start_timer == ("hold", 400)
    assert not KeyFilter(Config(hold_ms_text=0)).on_key(down(L, 5000), Context(typing=True)).swallow


def test_timer_after_tap_does_nothing():
    f = KeyFilter()
    f.on_key(down(L, 1000), CTX)
    f.on_key(up(L, 1100), CTX)
    assert f.on_timer("hold", 1300).emit == []


def test_max_hold_safety_net_and_reset():
    f = KeyFilter()
    f.on_key(down(L, 1000), CTX)
    f.on_timer("hold", 1300)
    d = f.on_timer("max", 61300)
    assert d.emit[0]["reason"] == "max_hold" and f.state == kh.SWALLOW
    assert f.on_key(up(L, 70000), CTX).swallow and f.state == kh.IDLE
    f.on_key(down(L, 80000), CTX)
    f.on_timer("hold", 80300)
    d = f.reset(80400)
    assert d.emit[0]["reason"] == "reset" and f.state == kh.IDLE and not f.mods


def test_inject_letter_only_when_idle():
    f = KeyFilter()
    f.on_key(down(L, 1000, scan=0x26), CTX)
    f.on_timer("hold", 1300)
    assert f.inject_letter().inject == []  # still held
    f.on_key(up(L, 1400), CTX)
    strokes = f.inject_letter().inject
    assert [(s.vk, s.down, s.scan) for s in strokes] == [(L, True, 0x26), (L, False, 0x26)]


def test_alternative_right_ctrl_hold_is_observed_never_swallowed():
    f = KeyFilter(Config(alt_vk=kh.VK_RCONTROL))
    d = f.on_key(down(kh.VK_RCONTROL, 1000, scan=0x1D), CTX)
    assert not d.swallow and d.start_timer == ("alt", 300)
    assert f.on_timer("alt", 1300).emit[0]["type"] == "ptt_down"
    d = f.on_key(up(kh.VK_RCONTROL, 2000, scan=0x1D), CTX)
    assert not d.swallow and d.emit == [{"type": "ptt_up", "t": 2000}]


def test_alternative_key_chord_is_not_push_to_talk():
    f = KeyFilter(Config(alt_vk=kh.VK_RCONTROL))
    f.on_key(down(kh.VK_RCONTROL, 1000, scan=0x1D), CTX)
    d = f.on_key(down(0x43, 1050), CTX)  # Ctrl+C
    assert not d.swallow
    assert f.on_timer("alt", 1300).emit == []


def test_config_from_settings_message():
    c = Config.from_msg({"type": "config", "key": "k", "holdMs": 50, "holdMsInTextFields": 0,
                         "altKey": "RightCtrl", "enabled": True})
    assert c.vk == ord("K") and c.hold_ms == 150 and c.hold_ms_text == 0 and c.alt_vk == kh.VK_RCONTROL
    assert Config.from_msg({"key": "??"}).vk == L


def test_armed_escape_cancels_a_hands_free_session_without_swallowing():
    f = KeyFilter()
    f.esc_armed = True  # woken by name: no key is held
    d = f.on_key(down(ESC, 1000), CTX)
    assert not d.swallow and d.emit == [{"type": "ptt_cancel", "t": 1000, "reason": "escape"}]
    assert not f.on_key(up(ESC, 1010), CTX).swallow
    assert f.on_key(down(ESC, 2000), CTX).emit == []  # once only: it disarms itself
