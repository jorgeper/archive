// The picture after it is drawn: the eye's exposure, a soft glow, a vignette and grain.
import * as THREE from 'three';

const quad = new THREE.PlaneGeometry(2, 2);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const pass = (fragmentShader, uniforms) => new THREE.Mesh(quad, new THREE.ShaderMaterial({depthTest: false, depthWrite: false, uniforms, fragmentShader, vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}'}));

export class Post {
  constructor(renderer) {
    this.r = renderer;
    const o = {type: THREE.HalfFloatType, samples: 4};
    this.main = new THREE.WebGLRenderTarget(4, 4, o);
    this.small = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, {type: THREE.HalfFloatType, depthBuffer: false}));
    this.blur = pass(`varying vec2 v;uniform sampler2D t;uniform vec2 d;uniform float cut;void main(){vec3 s=vec3(0.);float w=0.;for(int i=-6;i<=6;i++){float k=exp(-float(i*i)/14.);vec3 c=min(texture2D(t,v+d*float(i)).rgb,vec3(6.));s+=k*max(c-cut,0.);w+=k;}gl_FragColor=vec4(s/w,1.);}`, {t: {value: null}, d: {value: new THREE.Vector2()}, cut: {value: 0}});
    this.out = pass(`varying vec2 v;uniform sampler2D t,g;uniform float ex,dark,time,asp,wood;
      float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
      vec3 film(vec3 x){return clamp((x*(2.51*x+.06))/(x*(2.43*x+.62)+.14),0.,1.);}
      void main(){vec3 c=texture2D(t,v).rgb+texture2D(g,v).rgb*.35;c*=ex;
        // in the dark the eye loses colour first
        float l=dot(c,vec3(.2,.7,.1));c=mix(vec3(l)*vec3(.80,.97,1.18),c,smoothstep(.0,.06,l)*.45+.55);
        vec2 p=(v-.5)*vec2(asp,1.);c*=1.-smoothstep(.25,1.15,length(p))*.62;
        c=film(c);c=pow(c,vec3(1./2.2));
        float n=h(gl_FragCoord.xy+fract(time)*vec2(917.,631.))+h(gl_FragCoord.yx+fract(time*1.7)*vec2(433.,277.))-1.;
        c+=n*(.012+.020*smoothstep(.45,.0,l));
        gl_FragColor=vec4(c*(1.-dark),1.);}`, {t: {value: null}, g: {value: null}, ex: {value: 1}, dark: {value: 0}, time: {value: 0}, asp: {value: 1}, wood: {value: 0}});
    this.scene = new THREE.Scene();
  }
  size(w, h) {
    this.main.setSize(w, h);
    for (const s of this.small) s.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    this.out.material.uniforms.asp.value = w / h;
  }
  show(mesh, target) { this.scene.children.length = 0; this.scene.children.push(mesh); this.r.setRenderTarget(target); this.r.render(this.scene, camera); }
  render(scene, cam, {exposure, dark, time}) {
    const {r, main, small: [a, b]} = this, u = this.blur.material.uniforms, o = this.out.material.uniforms;
    r.setRenderTarget(main);
    r.render(scene, cam);
    u.t.value = main.texture; u.cut.value = .05; u.d.value.set(2.2 / a.width, 0); this.show(this.blur, a);
    u.t.value = a.texture; u.cut.value = 0; u.d.value.set(0, 2.2 / a.height); this.show(this.blur, b);
    o.t.value = main.texture; o.g.value = b.texture; o.ex.value = exposure; o.dark.value = dark; o.time.value = time;
    this.show(this.out, null);
  }
}
