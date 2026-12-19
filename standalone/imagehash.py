"""64-bit low-frequency DCT hash using the same imagehash.phash defaults."""
import numpy as np
from PIL import Image
from scipy.fftpack import dct


def phash(image):
    samples = np.asarray(image.convert('L').resize((32, 32), Image.Resampling.LANCZOS))
    block = dct(dct(samples, axis=0), axis=1)[:8, :8]
    return np.packbits(block > np.median(block)).tobytes().hex()
