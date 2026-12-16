"""Static time tiles for a channelwise convolution with a learned edge correction."""

import functools

import torch

SRC = r"""
typedef unsigned short H;
__device__ __forceinline__ float f32(H x) {
  float y;
  asm("cvt.f32.f16 %0, %1;" : "=f"(y) : "h"(x));
  return y;
}
__device__ __forceinline__ H f16(float x) {
  H y;
  asm("cvt.rn.f16.f32 %0, %1;" : "=h"(y) : "f"(x));
  return y;
}
extern "C" __global__ void chconv(
    const H *__restrict__ x, H *__restrict__ out, const long long *__restrict__ lens,
    const H *__restrict__ wc, const H *__restrict__ wm, const H *__restrict__ bc,
    const H *__restrict__ bm, const H *__restrict__ scales, int t, int d) {
  int b=blockIdx.z, i=blockIdx.y*R;
  int j=blockIdx.x*blockDim.x+threadIdx.x;
  int n=lens[b];
  int base=b*t*d+j;
  float g[K+R-1], c[R], m[R];
  #pragma unroll
  for (int q=0;q<K+R-1;++q) {
    int t0=i+q-K/2;
    g[q]=(t0>=0 && t0<n) ? f32(x[base+t0*d]) : 0.f;
  }
  #pragma unroll
  for (int z=0;z<R;++z) {
    c[z]=f32(bc[j]); m[z]=f32(bm[j]);
  }
  #pragma unroll
  for (int q=0;q<K;++q) {
    float a=q<=K/2 ? f32(wc[q*d+j]) : 0.f;
    float w=f32(wm[q*d+j]);
    #pragma unroll
    for (int z=0;z<R;++z) {
      if(q<=K/2) c[z]=fmaf(g[z+q],a,c[z]);
      m[z]=fmaf(g[z+q],w,m[z]);
    }
  }
  #pragma unroll
  for (int z=0;z<R;++z) {
    int l=i+z, r=l+K-n;
    float s=1.f;
    if(l<K)s+=f32(scales[l*d+j]);
    if(r>=0 && r<K)s+=f32(scales[(K+r)*d+j]);
    float y=fmaf(m[z],s,c[z]), u=y-1.f;
    float a=fmaxf(u,0.f)+logf(1.f+__expf(-fabsf(u)))-0.08f*y-0.3132617f;
    if(l<t) out[base+l*d]=f16(a);
  }
}
"""


@functools.lru_cache(maxsize=12)
def build(k, r):
    header, func = SRC.split('extern "C"', 1)
    return torch.cuda._compile_kernel(
        'extern "C"' + func, "chconv", header_code=f"#define K {k}\n#define R {r}\n" + header
    )


def depth(x, lens, p, r=8, block=64):
    b, t, d = x.shape
    k = p[1].size(0)
    assert (
        d % block == 0
        and x.is_contiguous()
        and x.dtype == torch.float16
        and lens.dtype == torch.int64
    )
    out = torch.empty_like(x)
    build(k, r)(
        grid=(d // block, (t + r - 1) // r, b), block=(block, 1, 1), args=[x, out, lens, *p, t, d]
    )
    return out
