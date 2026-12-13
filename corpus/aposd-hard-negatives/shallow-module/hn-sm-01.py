"""Readings from the greenhouse thermistor board."""

from greenhouse.hw import AdcChannel

_VREF = 3.3
_SCALE = 4095


class ThermistorProbe:
    """One thermistor on the analog board, read in physical units."""

    def __init__(self, channel: AdcChannel, offset_c: float = 0.0):
        self._channel = channel
        self._offset_c = offset_c

    def volts(self) -> float:
        return self._channel.sample() * _VREF / _SCALE

    def celsius(self) -> float:
        return (self.volts() - 0.5) * 100.0 + self._offset_c

    def fahrenheit(self) -> float:
        return self.celsius() * 9.0 / 5.0 + 32.0

    def kelvin(self) -> float:
        return self.celsius() + 273.15


def mean_celsius(probes):
    readings = [probe.celsius() for probe in probes]
    return sum(readings) / len(readings)
