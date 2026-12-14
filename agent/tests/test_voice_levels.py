"""Loudness math for the waveform and the "no speech" rule."""
from lgagent.voice import levels
from lgagent.voice.capture import silence, tone


def test_silence_is_silence():
    assert levels.rms_dbfs(silence(0.1)) == levels.SILENCE_DB
    assert levels.peak_dbfs(silence(0.1)) == levels.SILENCE_DB
    assert levels.rms_dbfs(b"") == levels.SILENCE_DB


def test_sine_levels_match_theory():
    # A sine's RMS is 3 dB below its peak.
    pcm = tone(0.5, db=-12.0)
    assert abs(levels.peak_dbfs(pcm) - (-12.0)) < 0.5
    assert abs(levels.rms_dbfs(pcm) - (-15.0)) < 0.5


def test_full_scale_square_is_zero_dbfs():
    block = (32767).to_bytes(2, "little", signed=True) + (-32768).to_bytes(2, "little", signed=True)
    assert abs(levels.rms_dbfs(block * 200)) < 0.01


def test_to_float_range():
    floats = levels.to_float(tone(0.05, db=0.0))
    assert max(floats) <= 1.0 and min(floats) >= -1.0
    assert len(floats) == 800


def test_voiced_counter_ignores_quiet_room_and_counts_speech():
    vc = levels.VoicedCounter()
    for _ in range(40):  # 1.3 s of room noise at -60 dBFS
        assert vc.add(-60.0, 32) is False
    assert vc.voiced_ms == 0
    for _ in range(10):  # 320 ms of speech
        vc.add(-25.0, 32)
    assert vc.voiced_ms == 320


def test_voiced_counter_floor_adapts_to_a_noisy_room():
    vc = levels.VoicedCounter()
    for _ in range(62):  # steady fan noise at -44 dBFS (just above the absolute threshold)
        vc.add(-44.0, 32)
    assert vc.floor == -44.0 or vc.floor == -40.0 or vc.floor >= -45
    before = vc.voiced_ms
    vc.add(-43.0, 32)  # barely louder than the noise: not speech
    assert vc.voiced_ms == before
