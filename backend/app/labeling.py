"""Connected-component labelling in plain NumPy.

Replaces scipy.ndimage.label so the deployed bundle does not need SciPy (about 110 MB), which matters on serverless
hosts with a function-size limit. Works on runs (horizontal stretches of True pixels) instead of single pixels, so
the Python-level work scales with the number of runs, not the number of pixels.
"""
import numpy as np


def label(mask, eight=False):
    """Return (labels, count). labels is int32 with 0 = background and 1..count numbered in raster order of each
    component's first pixel (the same numbering scipy produces). eight=True joins diagonal neighbours."""
    mask = np.asarray(mask, bool)
    H, W = mask.shape
    lab = np.zeros((H, W), np.int32)
    if not mask.any():
        return lab, 0
    pad = np.zeros((H, W + 2), np.int8)
    pad[:, 1:-1] = mask
    d = np.diff(pad, axis=1)                      # +1 where a run starts, -1 just after it ends
    sr, sc = np.nonzero(d == 1)
    er, ec = np.nonzero(d == -1)                  # same row-major order, so starts and ends pair up
    n = len(sr)
    K = W + 3                                     # larger than any column key, so keys sort by (row, column)
    skey, ekey = sr * K + sc, er * K + ec
    e = 1 if eight else 0
    prev = sr - 1
    lo = np.searchsorted(ekey, prev * K + sc - e, side="right")   # first run in the row above that ends after this one starts
    hi = np.searchsorted(skey, prev * K + ec + e, side="left")    # first run that starts at or after this one ends
    cnt = np.maximum(hi - lo, 0)
    total = int(cnt.sum())
    parent = np.arange(n)
    if total:
        b = np.repeat(np.arange(n), cnt)
        a = np.arange(total) - np.repeat(np.cumsum(cnt) - cnt, cnt) + np.repeat(lo, cnt)
        while True:                               # hook the larger root under the smaller one, then flatten
            pa, pb = parent[a], parent[b]
            if (pa == pb).all():
                break
            m = np.minimum(pa, pb)
            np.minimum.at(parent, pa, m)
            np.minimum.at(parent, pb, m)
            while True:
                pp = parent[parent]
                if (pp == parent).all():
                    break
                parent = pp
    roots, ids = np.unique(parent, return_inverse=True)
    ids = ids.astype(np.int32) + 1
    delta = np.zeros((H, W + 1), np.int32)        # paint each run by +id at its start and -id after its end
    delta[sr, sc] += ids
    delta[er, ec] -= ids
    lab = np.cumsum(delta, axis=1, dtype=np.int32)[:, :W]
    return lab, len(roots)


def sizes(lab, count):
    return np.bincount(lab.ravel(), minlength=count + 1)[1:]
