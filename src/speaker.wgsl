// Time-major fp32. All addresses are scalar offsets in aligned vec4 arrays.
// Each input sequence has its own pooling domain and recurrent states.
struct Params {
    x:u32, y:u32, z:u32, dst:u32,
    steps:u32, cols:u32, input_steps:u32, channels:u32,
    w:u32, bias:u32, k:u32, stride:u32,
    act:u32, panel:u32, reserved1:u32, batch:u32,
}
@group(0) @binding(0) var<storage,read_write> arena:array<vec4f>;
@group(0) @binding(1) var<storage,read> coeff:array<vec4f>;
@group(0) @binding(2) var<uniform> p:Params;
fn read4(i:u32)->vec4f {return arena[i/4];}
fn w(i:u32)->vec4f {return coeff[i/4];}
fn put(i:u32,v:vec4f) {arena[(p.dst+i)/4]=v;}

// SincNet uses a stride of ten samples. Its first convolution is the only
// one that can start two floats into a vector. Never materialize im2col.
fn input_tile(row:u32,k:u32)->vec4f {
    if row>=p.steps*p.batch || k>=p.k {return vec4f(0.);}
    var offset=p.x+row*p.k+k;
    if p.stride!=p.k {
        offset=p.x+(row/p.steps)*p.input_steps*p.channels+(row%p.steps)*p.stride+k;
    }
    let a=read4(offset);
    if (offset&2u)!=0u {return vec4f(a.zw,read4(offset+4).xy);}
    return a;
}
fn finish(row:u32,col:u32,s:vec4f){
    if row>=p.steps*p.batch || col>=p.cols {return;}
    var y=s+w(p.bias+col);
    if p.act==1u {y=max(y,vec4f(0.));}
    if p.act==2u {y=max(y,y*.01);}
    put(row*p.cols+col,y);
}

var<workgroup> tile_w:array<vec4f,128>;
var<workgroup> tile_x:array<vec4f,256>;
@compute @workgroup_size(8,16)
fn project(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_id) lid:vec3u) {
    let lane=lid.y*8+lid.x;
    let col=block.x*32+lid.x*4;
    let row=block.y*64+lid.y;
    let w0=p.w+col/p.panel*p.k*p.panel+col%p.panel;
    var a=vec4f(0.);var b=vec4f(0.);var c=vec4f(0.);var d=vec4f(0.);
    for(var start=0u;start<p.k;start+=16u){
        var v=vec4f(0.);
        if col<p.cols && start+lid.y<p.k {v=w(w0+(start+lid.y)*p.panel);}
        tile_w[lane]=v;
        let i=block.y*64+lane/4;
        let k=start+lane%4*4;
        tile_x[lane]=input_tile(i,k);
        tile_x[lane+128]=input_tile(i+32,k);
        workgroupBarrier();
        for(var j=0u;j<4u;j++){
            let index=lid.y*4+j;
            let aa=tile_x[index];
            let bb=tile_x[index+64];
            let cc=tile_x[index+128];
            let dd=tile_x[index+192];
            for(var t=0u;t<4u;t++){
                let m=tile_w[(j*4+t)*8+lid.x];
                a=fma(vec4f(aa[t]),m,a);
                b=fma(vec4f(bb[t]),m,b);
                c=fma(vec4f(cc[t]),m,c);
                d=fma(vec4f(dd[t]),m,d);
            }
        }
        workgroupBarrier();
    }
    finish(row,col,a); finish(row+16,col,b); finish(row+32,col,c); finish(row+48,col,d);
}

var<workgroup> sums:array<vec4f,64>;
fn mean(lane:u32,v:vec4f)->vec4f{
    sums[lane]=v;
    workgroupBarrier();
    for(var m=32u;m>0u;m/=2u){
        if lane<m {sums[lane]+=sums[lane+m];}
        workgroupBarrier();
    }
    let result=sums[0]/f32(p.steps);
    workgroupBarrier();
    return result;
}
fn pooled(base:u32,i:u32)->vec4f {
    let ix=base+i*3*p.cols;
    var a=read4(ix);var b=read4(ix+p.cols);var c=read4(ix+2*p.cols);
    if p.k==1u {a=abs(a);b=abs(b);c=abs(c);}
    return max(a,max(b,c));
}
@compute @workgroup_size(64)
fn pool_norm(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32) {
    let col=block.x*4;
    let base=p.x+block.y*p.input_steps*p.cols+col;
    var sum=vec4f(0.);
    for(var i=lane;i<p.steps;i+=64u){sum+=pooled(base,i);}
    let avg=mean(lane,sum);
    var squares=vec4f(0.);
    for(var i=lane;i<p.steps;i+=64u){
        let d=pooled(base,i)-avg;
        squares+=d*d;
    }
    let mul=w(p.w+col)*inverseSqrt(mean(lane,squares)+1e-5);
    let add=w(p.bias+col);
    for(var i=lane;i<p.steps;i+=64u){
        let v=(pooled(base,i)-avg)*mul+add;
        put((block.y*p.steps+i)*p.cols+col,max(v,v*.01));
    }
}

// Four gates per neuron in ONNX order (input, output, forget, cell).
// The 589 recurrent steps stay on the device. Directions run concurrently.
var<workgroup> hidden:array<f32,128>;
@compute @workgroup_size(128)
fn recurrent(@builtin(workgroup_id) block:vec3u,@builtin(local_invocation_index) lane:u32) {
    let dir=block.x;
    let weight=p.w+dir*65536+lane*4;
    var cell=0.;
    hidden[lane]=0.;
    workgroupBarrier();
    for(var i=0u;i<p.steps;i++){
        let t=block.y*p.steps+select(i,p.steps-1-i,dir==1);
        var gates=read4(p.x+t*1024+dir*512+lane*4);
        for(var j=0u;j<128u;j+=4u){
            let k=weight+j*512;
            gates=fma(w(k),vec4f(hidden[j]),gates);
            gates=fma(w(k+512),vec4f(hidden[j+1]),gates);
            gates=fma(w(k+1024),vec4f(hidden[j+2]),gates);
            gates=fma(w(k+1536),vec4f(hidden[j+3]),gates);
        }
        // Saturation is exact to fp32 precision. Some Metal fast-math
        // paths produce NaNs for tanh of large, finite cell states.
        let gate=vec3f(1.)/(1.+exp(clamp(-gates.xyz,vec3f(-30.),vec3f(30.))));
        cell=cell*gate.z+gate.x*tanh(clamp(gates.w,-10.,10.));
        workgroupBarrier();
        hidden[lane]=gate.y*tanh(clamp(cell,-10.,10.));
        workgroupBarrier();
        if lane<32u{
            let j=lane*4;
            put(t*256+dir*128+j,vec4f(hidden[j],hidden[j+1],hidden[j+2],hidden[j+3]));
        }
    }
}

@compute @workgroup_size(64)
fn depth(@builtin(global_invocation_id) id:vec3u){
    let pos=id.x*4;
    if pos>=p.steps*p.cols{return;}
    let t=pos/p.cols;
    let col=pos%p.cols;
    var v=vec4f(0.);
    for(var i=0u;i<p.bias;i++){
        let row=t+i-p.bias/2;
        if row<p.steps {v=fma(read4(p.x+(id.y*p.steps+row)*p.cols+col),w(p.w+i*p.cols+col),v);}
    }
    put(id.y*p.steps*p.cols+pos,v);
}
@compute @workgroup_size(64)
fn excite(@builtin(global_invocation_id) id:vec3u){
    let pos=id.x*4;
    if pos>=p.steps*p.cols{return;}
    let i=id.y*p.steps*p.cols+pos;
    let scale=1.+exp(clamp(-read4(p.y+id.y*p.cols+pos%p.cols),vec4f(-30.),vec4f(30.)));
    var v=read4(p.x+i)/scale;
    if p.w!=0u {v+=read4(p.z+i);}
    put(i,max(v,vec4f(0.)));
}

@compute @workgroup_size(64)
fn attention(@builtin(global_invocation_id) id:vec3u){
    let pos=id.x*4;
    if pos>=p.steps*p.cols{return;}
    let i=id.y*p.steps*p.cols+pos;
    let col=pos%p.cols;
    let v=read4(p.x+i)+read4(p.y+id.y*p.cols+col);
    put(i,tanh(clamp(max(v,vec4f(0.))*w(p.w+col)+w(p.bias+col),vec4f(-10.),vec4f(10.))));
}
fn stats(id:vec3u,kind:u32){
    let j=id.x*4;
    if j>=p.channels{return;}
    let start=id.y*p.input_steps*p.channels+j;
    var avg=vec4f(0.);var square=vec4f(0.);
    if kind==2u{
        var top=vec4f(-1e30);
        for(var t=0u;t<p.input_steps;t++){top=max(top,read4(p.y+start+t*p.channels));}
        var denom=vec4f(0.);
        for(var t=0u;t<p.input_steps;t++){
            let i=start+t*p.channels;
            let prob=exp(read4(p.y+i)-top);
            let v=read4(p.x+i);
            denom+=prob;
            avg+=v*prob;
            square+=v*v*prob;
        }
        avg/=denom;
        square=square/denom-avg*avg;
    }else{
        for(var t=0u;t<p.input_steps;t++){avg+=read4(p.x+start+t*p.channels);}
        avg/=f32(p.input_steps);
        if kind==1u{
            for(var t=0u;t<p.input_steps;t++){
                let v=read4(p.x+start+t*p.channels)-avg;
                square+=v*v;
            }
            square/=f32(p.input_steps);
        }
    }
    put(id.y*p.cols+j,avg);
    if kind!=0u{put(id.y*p.cols+p.channels+j,sqrt(max(square,vec4f(1e-10))));}
}
@compute @workgroup_size(64) fn average(@builtin(global_invocation_id) id:vec3u){stats(id,0u);}
@compute @workgroup_size(64) fn moments(@builtin(global_invocation_id) id:vec3u){stats(id,1u);}
@compute @workgroup_size(64) fn weighted(@builtin(global_invocation_id) id:vec3u){stats(id,2u);}
