import { useEffect, useRef } from 'react';

/**
 * Animated topographic-contour shader: "market terrain" lines drifting over a dark field, with a
 * soft glow in the accent colour. Pure WebGL, no dependencies. It pauses off screen, renders a single
 * still frame for people who prefer reduced motion, and falls back to the CSS background without WebGL.
 */
const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FRAG = `precision mediump float;
uniform vec2 r;uniform float t;uniform vec3 a;uniform vec3 b;uniform vec3 c;uniform float s;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1,0)),u.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float v=0.,w=.5;for(int i=0;i<5;i++){v+=w*n(p);p=p*2.03+vec2(1.7,9.2);w*=.5;}return v;}
void main(){
  vec2 uv=gl_FragCoord.xy/r;vec2 p=uv*vec2(r.x/r.y,1.)*1.6+vec2(s,s*.37);
  float tt=t*.035;
  vec2 q=vec2(fbm(p+tt),fbm(p+vec2(5.2,1.3)-tt));
  float e=fbm(p+2.2*q+vec2(tt*.6,-tt*.4));
  float lines=abs(fract(e*11.)-.5)/fwidth(e*11.);
  float l=1.-min(lines,1.);
  float major=1.-min(abs(fract(e*2.75)-.5)/fwidth(e*2.75),1.);
  vec3 col=mix(a,b,smoothstep(.15,.95,e));
  col+=c*pow(smoothstep(.45,.9,e),2.)*.55;
  col=mix(col,col+vec3(.55),l*.16+major*.22);
  float g=h(gl_FragCoord.xy+t)*.035;
  float v=smoothstep(1.25,.25,length(uv-vec2(.72,.35)));
  gl_FragColor=vec4(col*(.72+.38*v)+g,1.);
}`;

const hex = (value: string) => {
  const n = parseInt(value.replace('#', ''), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};

export function ShaderCanvas({ className = '', base = '#0e1210', mid = '#1d2a33', glow = '#e0263f', seed = 0 }: { className?: string; base?: string; mid?: string; glow?: string; seed?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const gl = element?.getContext('webgl', { antialias: false, premultipliedAlpha: false });
    if (!element || !gl) return;
    gl.getExtension('OES_standard_derivatives');
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, type === gl.FRAGMENT_SHADER ? `#extension GL_OES_standard_derivatives : enable\n${source}` : source);
      gl.compileShader(shader);
      return shader;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const u = (name: string) => gl.getUniformLocation(program, name);
    gl.uniform3fv(u('a'), hex(base)); gl.uniform3fv(u('b'), hex(mid)); gl.uniform3fv(u('c'), hex(glow)); gl.uniform1f(u('s'), seed);
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame = 0, visible = true;
    const start = performance.now() - seed * 9000;
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      element.width = Math.max(1, Math.round(element.clientWidth * ratio));
      element.height = Math.max(1, Math.round(element.clientHeight * ratio));
      gl.viewport(0, 0, element.width, element.height);
      gl.uniform2f(u('r'), element.width, element.height);
    };
    const draw = (now: number) => {
      gl.uniform1f(u('t'), (now - start) / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!still && visible) frame = requestAnimationFrame(draw);
    };
    resize();
    element.dataset.ready = 'true';
    const observer = new ResizeObserver(() => { resize(); if (still || !visible) draw(performance.now()); });
    observer.observe(element);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      cancelAnimationFrame(frame);
      if (visible) frame = requestAnimationFrame(draw);
    });
    io.observe(element);
    frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); io.disconnect(); gl.getExtension('WEBGL_lose_context')?.loseContext(); };
  }, [base, mid, glow, seed]);
  return <canvas ref={canvas} className={`shader-canvas ${className}`} aria-hidden="true" />;
}
