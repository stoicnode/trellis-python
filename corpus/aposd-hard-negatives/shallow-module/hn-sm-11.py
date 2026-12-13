class Volume:
    """Output level of the playback device, 0 (silent) to 100."""

    STEP = 5

    def __init__(self, mixer, level=50):
        self._mixer = mixer
        self._level = max(0, min(100, level))
        self._before_mute = self._level

    @property
    def level(self):
        return self._level

    def set(self, level):
        self._level = max(0, min(100, int(level)))
        self._mixer.set_gain(self._level / 100)

    def louder(self):
        self.set(self._level + self.STEP)

    def quieter(self):
        self.set(self._level - self.STEP)

    def mute(self):
        self._before_mute = self._level or self._before_mute
        self.set(0)

    def unmute(self):
        self.set(self._before_mute)
