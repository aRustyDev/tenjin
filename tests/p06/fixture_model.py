"""Small deterministic pyfunc loader, available only on the local test path."""
from pathlib import Path


class Scale:
    def __init__(self, factor):
        self.factor = factor

    def predict(self, values):
        return [value * self.factor for value in values]


def _load_pyfunc(path):
    return Scale(int((Path(path) / "weights.txt").read_text()))
