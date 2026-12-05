"""Use supported Lightning FP32 inference on CPUs without native BF16 matrix operations."""
import sys
from importlib.metadata import version

from boltz import main
from pytorch_lightning import Trainer


class FP32Trainer(Trainer):
    def __init__(self, *args, **kwargs):
        kwargs["precision"] = "32-true"
        super().__init__(*args, **kwargs)


if __name__ == "__main__":
    if version("boltz") != "2.2.1":
        raise RuntimeError("Revalidate the CPU precision adapter for this Boltz release")
    # Boltz 2.2.1 hardcodes mixed BF16 for all Boltz-2 devices, including AVX2 CPUs.
    main.Trainer = FP32Trainer
    main.predict.main(args=sys.argv[1:])
