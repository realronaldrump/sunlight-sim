"""Primo quad. Run with Blender 5.2 LTS, --background --factory-startup --python primo.py -- DIR.
Distances in metres. Construction coordinates are X right, Y up from seat origin, Z aft.
The .blend uses Blender's Z up. Both GLBs use Sunlight Sim's Y up and -Z forward.
"""
import bpy, math, os, json, sys, struct, zlib, random
from pathlib import Path
from mathutils import Vector as V, Matrix
from math import pi, sin, cos, atan2, radians
if not bpy.app.background or '--' not in sys.argv:
    raise RuntimeError('Run this generator in background mode with an output directory after --')
OUT=Path(sys.argv[sys.argv.index('--')+1]).resolve()
if any((OUT/k).exists() for k in ['Primo.blend','Primo.glb','Primo-far.glb','draft.png']):
    raise FileExistsError('Choose a new output directory to preserve previous builds')
OUT.mkdir(parents=True,exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.name='Primo | Sunlight'
scene.unit_settings.system='METRIC'
scene.render.fps=24
scene.frame_start=1
scene.frame_end=120
scene.render.engine='CYCLES'
scene.cycles.samples=24
scene.cycles.use_denoising=True
scene.cycles.max_bounces=5
scene.cycles.sample_clamp_indirect=5
scene.render.resolution_x=1450
scene.render.resolution_y=1600
scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG'
scene.render.film_transparent=False
scene.view_settings.view_transform='AgX'
scene.view_settings.look='AgX - Medium High Contrast'
scene.view_settings.exposure=-.46
scene.render.filepath='//Primo.png'
scene.world=bpy.data.worlds.new('Alpine daylight')
scene.world.use_nodes=True
def link(obj,coll):
    coll.objects.link(obj)
    return obj
def collection(name):
    c=bpy.data.collections.new(name)
    scene.collection.children.link(c)
    return c
def empty(name,col,at=(0,0,0),parent=None):
    ob=link(bpy.data.objects.new(name,None),col)
    ob.empty_display_size=.11
    ob.parent=parent
    ob.location=at
    return ob
def B(p):return V((p[0],-p[2],p[1]))
def G(p):return (p[0],p[2],-p[1])
def linear(hexval):
    def f(x):return ((x+.055)/1.055)**2.4 if x>.04045 else x/12.92
    return tuple(f(int(hexval[k:k+2],16)/255) for k in (0,2,4))+(1.,)
# Material name, sRGB, metalness, roughness, procedural microstructure frequency
surfaces=[
 ('Hot-dip galvanized steel','b7c2c9',.73,.38,103),
 ('Drawn aluminium','d9e1e4',.79,.30,228),
 ('Graphite powder coat','303b43',.45,.37,330),
 ('Embossed marine vinyl','19232e',.015,.47,525),
 ('Vulcanized rubber','101820',.015,.68,350),
 ('Locknut | zinc nickel','778893',.86,.28,135),
 ('Reflective ivory','f5f5ed',.12,.37,0),
 ('Safety amber','ffa31c',.12,.36,0),
 ('Witness lacquer','e4412a',.15,.31,0),
 ('Edge welt','394954',.025,.52,380),
 ('Shadow steel','596976',.67,.48,110),
 ('Underseat black','242f3a',.08,.64,200),
]
ZN,AL,CO,VIN,RUB,NUT,IV,AM,RED,WEL,DK,PAN=range(len(surfaces))
mats=[]
for name,color,metal,rough,freq in surfaces:
    m=bpy.data.materials.new(name); m.diffuse_color=linear(color); m.use_nodes=True
    m.metallic=metal; m.roughness=rough
    nt=m.node_tree; P=nt.nodes.get('Principled BSDF')
    P.inputs['Base Color'].default_value=m.diffuse_color
    P.inputs['Metallic'].default_value=metal
    P.inputs['Roughness'].default_value=rough
    if freq:
        n=nt.nodes.new('ShaderNodeTexNoise'); n.location=(-680,150); n.inputs['Scale'].default_value=freq
        n.inputs['Detail'].default_value=2.0
        t=nt.nodes.new('ShaderNodeTexCoord');t.location=(-920,150)
        nt.links.new(t.outputs['Object'],n.inputs['Vector'])
        ramp=nt.nodes.new('ShaderNodeMapRange');ramp.location=(-390,100)
        ramp.inputs['To Min'].default_value=rough-.16
        ramp.inputs['To Max'].default_value=rough+.16
        nt.links.new(n.outputs['Fac'],ramp.inputs[0]);nt.links.new(ramp.outputs[0],P.inputs['Roughness'])
        b=nt.nodes.new('ShaderNodeBump');b.location=(-315,-185)
        b.inputs['Strength'].default_value=.34 if metal<.1 else .20
        b.inputs['Distance'].default_value=.00056 if metal<.1 else .00019
        nt.links.new(n.outputs['Fac'],b.inputs['Height']);nt.links.new(b.outputs['Normal'],P.inputs['Normal'])
    if VIN==len(mats):
        P.inputs['Coat Weight'].default_value=.18;P.inputs['Coat Roughness'].default_value=.39
    mats.append(m)
studio=collection('03   |   Studio and haul rope   •   excluded from GLB')
piv={'grip':V((0,3,0)),'body':V((0,3,0)),'restraint':V((0,.52,.36))}
def init(near):
    global col,roots,objects,motion,D
    D=near
    col=collection('01   |   Close chair' if D else '02   |   Distant chair')
    tag='Near' if D else 'Far'
    roots={'grip':empty(tag+'   •   Cable grip',col),'body':empty(tag+'   •   Swing',col)}
    roots['restraint']=empty(tag+'   •   Safety bar',col,B(piv['restraint']-piv['body']),roots['body'])
    roots['restraint']['open_degrees']=102.0
    roots['restraint']['axis']='local X'
    objects=[]
    motion='body'
def mesh(label,mat,vs,fs,smooth=False,hard=(),decor=False):
    data=bpy.data.meshes.new(label)
    data.from_pydata([B(V(v)-piv[motion]) for v in vs],[],fs)
    data.update()
    if smooth:
        for p in data.polygons:p.use_smooth=True
    for i in hard:data.polygons[i].use_smooth=False
    ob=link(bpy.data.objects.new(label,data),studio if decor else col)
    data.materials.append(mats[mat])
    if not decor:
        ob.parent=roots[motion]; objects.append((motion,ob,mat))
    return ob
def rings(label,mat,rows,smooth=True,cap=True,decor=False):
    n=len(rows[0])
    fs=[(i*n+j,i*n+(j+1)%n,(i+1)*n+(j+1)%n,(i+1)*n+j) for i in range(len(rows)-1) for j in range(n)]
    if cap:
        fs.extend([list(reversed(range(n))),list(range(n*(len(rows)-1),n*len(rows)))])
    return mesh(label,mat,[v for row in rows for v in row],fs,smooth,(-1,-2) if cap else (),decor)
def path(points,bend=.1,steps=4):
    p=list(map(V,points))
    out=[p[0]]
    for a,b,c in zip(p,p[1:],p[2:]):
        d=min(bend,(b-a).length*.47,(c-b).length*.47)
        u=b+(a-b).normalized()*d; w=b+(c-b).normalized()*d
        for k in range(steps+1):
            t=k/steps
            out.append(u*(1-t)**2+2*t*(1-t)*b+w*t*t)
    return out+[p[-1]]
def tube(name,mat,pts,r,n=10,bend=.105,steps=4,cap=True,decor=False,flat=False):
    p=path(pts,bend,steps if D else 2) if len(pts)>2 else list(map(V,pts))
    if not D:n=min(n,5)
    rows=[]; u=None
    for i,c in enumerate(p):
        tang=(p[min(i+1,len(p)-1)]-p[max(i-1,0)]).normalized()
        if u is None:u=tang.orthogonal().normalized()
        v=tang.cross(u).normalized();u=v.cross(tang).normalized()
        rows.append([c+r*(u*cos(j*2*pi/n)+v*sin(j*2*pi/n)) for j in range(n)])
    return rings(name,mat,rows,not flat,cap,decor)
def rod(name,mat,a,b,r,n=10,**kw):return tube(name,mat,[a,b],r,n,**kw)
def block(name,mat,center,sz,b=.0,tilt=0,steps=1,soft=False,decor=False):
    # Ring loft along local X. Rolled edges on the vinyl and pressed steel.
    x,y,z=(s*.5 for s in sz)
    R=Matrix.Rotation(tilt,3,'X')
    b=min(b,min(x,y,z)*.96) if D else 0
    sections=[(-x,0),(x,0)]
    if b:
        sections=[(-x,.72*b),(-x+b,0),(x-b,0),(x,.72*b)]
        if soft:
            sections=[(-x,b*.87),(-x+b*.21,b*.37),(-x+b,0),(x-b,0),(x-b*.21,b*.37),(x,b*.87)]
    rows=[]
    for xx,inset in sections:
        row=[]
        for k,(sy,sz0) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
            for j in range((steps if b else 0)+1):
                a=(k+j/steps)*pi/2
                dy=sy*(y-b)+(b-inset)*cos(a)
                dz=sz0*(z-b)+(b-inset)*sin(a)
                row.append(V(center)+R@V((xx,dy,dz)))
        rows.append(row)
    return rings(name,mat,rows,b>0,True,decor)
def bolt(name,at,axis,r,washer=True):
    p=V(at);u=V(axis).normalized()
    if washer:rod(name+' • washer',NUT,p-u*r*.25,p+u*r*.16,r*1.42,10)
    rod(name+' • hex',AL,p,p+u*r*.68,r,6,flat=True)
def beam(name,mat,a,b,w,h):
    a,b=V(a),V(b);u=(b-a).normalized()
    v=V((1,0,0));v=(v-u*v.dot(u)).normalized();k=u.cross(v)
    return rings(name,mat,[[p+v*i*w*.5+k*j*h*.5 for i,j in [(1,1),(-1,1),(-1,-1),(1,-1)]] for p in (a,b)],False)
def build():
    global motion
    # The two halves straddle the existing 60 mm in-game rope.
    motion='grip'
    for s in [-1,1]:
        block('Forged jaw',ZN,(s*.048,3,0),(.04,.09,.285),.012)
        if D:
            for end in [-1,1]:
                block('Guide lip',DK,(s*.046,3,end*.148),(.035,.078,.027),.008)
    block('Saddle',DK,(0,2.94,0),(.137,.046,.225),.009)
    rod('Bearing spindle',ZN,(-.158,2.91,.008),(.15,2.91,.008),.048,14)
    if D:
        for s in [-1,1]:
            for z in [-.088,.088]:
                bolt('Jaw clamp',(s*.069,2.985,z),(s,0,0),.017)
            rod('Spindle seal',RUB,(s*.106,2.91,.008),(s*.121,2.91,.008),.052,12)
            rod('End bush',NUT,(s*.125,2.91,.008),(s*.152,2.91,.008),.052,12)
            bolt('Axle head',(s*.156,2.91,.008),(s,0,0),.034,False)
            block('Registration stripe',RED,(s*.179,2.912,.008),(.003,.011,.050))
    motion='body'
    # J-shaped round shank clears the heads and rolls back into the crown.
    tube('Suspension • bent shank',ZN,[(0,2.913,.008),(.058,2.795,.025),(.278,2.54,.415),(.303,2.39,.49),(.303,1.60,.49),(.169,1.461,.46),(0,1.464,.46)],.047,14,.17,5)
    rod('Hanger trunnion',AL,(-.069,2.91,.008),(.069,2.91,.008),.064,12)
    if D:
        rod('Lower collar',NUT,(.303,1.704,.49),(.303,1.73,.49),.050,12)
        rod('Inspection mark',AM,(.303,1.731,.49),(.303,1.752,.49),.049,12)
        for s in [-1,1]:
            rod('Thrust bushing',DK,(s*.069,2.91,.008),(s*.088,2.91,.008),.057,12)
    tube('Carrier • return hoop',ZN,[(-1.239,-.065,.36),(-1.239,.30,.39),(-1.239,1.42,.46),(1.239,1.42,.46),(1.239,.30,.39),(1.239,-.065,.36)],.0345,12,.238,6)
    block('Crown casting',ZN,(0,1.421,.46),(.321,.155,.105),.018)
    block('Badge backing',CO,(0,1.42,.46),(.256,.132,.114),.006)
    for sign in [-1,1]:
        # Thin number faces sit behind the game's dynamic plate.
        block('Enamel blank',IV,(0,1.42,.46+sign*.0585),(.24,.12,.003))
    if D:
        for s in [-1,1]:
            for y in [1.372,1.47]:bolt('Crown fastener',(s*.142,y,.407),(0,0,-1),.012)
            rod('Diagonal web',ZN,(s*.094,1.366,.46),(s*.606,1.42,.46),.022,7)
        tube('Recovery eye',AL,[(-.056,1.39,.497),(-.056,1.32,.636),(-.056,1.234,.636),(.056,1.234,.636),(.056,1.32,.636),(.056,1.39,.497)],.008,7,.060,3)
        # Removable studio fleet number 01. Numbered dynamically in Sunlight Sim.
        for s in (-1,1):
            z=.46+s*.0606
            for dx,dy,w,h in [(-.016,.036,.034,.009),(-.016,-.036,.034,.009),(-.033,0,.009,.074),(.001,0,.009,.074),(.030,0,.011,.081),(.024,.034,.013,.009)]:
                block('01 • studio plate',CO,(s*dx,1.42+dy,z),(w,h,.0009),decor=True)
            block('Amber tab',AM,(-s*.092,1.42,z),(.012,.082,.001),decor=True)
    for z in (-.104,.345):
        rod('Seat rail',ZN,(-1.248,-.063,z),(1.248,-.063,z),.024,9)
    rod('Lumbar rail',ZN,(-1.24,.26,.412),(1.24,.26,.412),.032,10)
    for s in [-1,1]:
        x=1.239*s
        tube('Sled • rolled cradle',ZN,[(x,.272,.39),(x,-.064,.36),(x,-.064,-.101),(x,.012,-.114)],.026,10,.135,4)
        tube('Armrest',CO,[(x,.244,.384),(x,.218,.01),(x,.092,-.113),(x,-.025,-.103)],.021,10,.061,4)
        rod('Hinge spindle',DK,(s*1.129,.52,.36),(s*1.282,.52,.36),.042,12)
        if D:
            rod('Armrest sleeve',RUB,(x,.239,.307),(x,.221,.049),.0285,10)
            block('Hinge clevis',ZN,(x,.512,.392),(.064,.143,.103),.014,.065)
            bolt('Pivot lock',(s*1.283,.52,.36),(s,0,0),.026)
            for y in (-.062,.26):
                bolt('Seat fastener',(s*1.264,y,.354 if y<0 else .398),(s,0,0),.016)
            for y,h,mat in [(.778,.044,AM),(.82,.014,CO),(.749,.009,CO)]:
                z=.39+(y-.30)*.0625
                rod('Visibility band',mat,(x,y-h/2,z-h*.03125),(x,y+h/2,z+h*.03125),.0358,12)
    # Four sewn cushion bays share a pan and a rail. Preserve the 35 mm contact plane.
    block('Seat pan',PAN,(0,-.04,.12),(2.406,.023,.472),.007)
    for i,x in enumerate([-.90,-.30,.30,.90]):
        block('Seat %d • vinyl'%(i+1),VIN,(x,-.003,.12),(.595,.076,.488),.032,0,3,True)
        block('Back %d • vinyl'%(i+1),VIN,(x,.288,.353),(.595,.349,.085),.036,.123,3,True)
        if D:
            rod('Front piping',WEL,(x-.276,.004,-.123),(x+.276,.004,-.123),.0033,6)
            rod('Top piping',WEL,(x-.273,.461,.361),(x+.273,.461,.361),.0031,6)
            for s in [-1,1]:
                a=x+s*.26
                rod('Pressed pleat',VIN,(a,.157,.294),(a,.409,.325),.0047,6)
            block('Undertray ribs',DK,(x,-.064,.119),(.047,.048,.487),.008)
            block('Lumbar stay',ZN,(x,.277,.411),(.065,.283,.031),.007,.123)
            for y in (.185,.368):bolt('Back fastener',(x,y,.43+(y-.278)*.123),(0,0,1),.011,False)
    motion='restraint'
    # One rigid safety assembly with gooseneck ski supports, rotating about the stock pivot.
    tube('Lap hoop',AL,[(-1.157,.52,.36),(-1.157,.48,-.425),(1.157,.48,-.425),(1.157,.52,.36)],.022,12,.125,6)
    for s in [-1,1]:
        x=1.157*s
        rod('Hinge boss',ZN,(s*1.14,.52,.36),(s*1.187,.52,.36),.046,12)
        if D:
            bolt('Inside pin',(s*1.13,.52,.36),(-s,0,0),.023,False)
            rod('Lever sleeve',CO,(x,.519,.34),(x,.508,.112),.029,10)
            rod('Lever end',NUT,(x,.508,.112),(x,.507,.093),.030,10)
    for x in [-.90,-.30,.30,.90]:
        a=x-.169; b=x+.169
        rod('Lap cushion',RUB,(a,.48,-.425),(b,.48,-.425),.034,12)
        if D:
            for p in [a,b]:
                rod('Pad ferrule',CO,(p-.009,.48,-.425),(p+.009,.48,-.425),.035,12)
            for p in (a+.025,b-.025):
                rod('Raised grip',WEL,(p-.003,.48,-.425),(p+.003,.48,-.425),.0346,10,cap=False)
    if D:
        rod('Center grip',CO,(-.068,.48,-.425),(.068,.48,-.425),.03,12)
        rod('Center amber',AM,(-.04,.48,-.425),(.04,.48,-.425),.0308,12,cap=False)
    for s in [-1,1]:
        x=s*.6
        tube('Footrest • return',ZN,[(x,.48,-.425),(x,.19,-.436),(x,-.44,-.457),(x,-.635,-.353)],.020,10,.14,4)
        rod('Split clamp',CO,(x-.054,.48,-.425),(x+.054,.48,-.425),.036,12)
        block('Footrest deck',CO,(x,-.646,-.352),(.693,.042,.142),.017)
        if D:
            block('Clamp gusset',DK,(x,.422,-.428),(.062,.092,.051),.009)
            bolt('Gusset bolt',(x,.425,-.453),(0,0,-1),.012,False)
            rod('Boot protector',RUB,(x,.358,-.430),(x,.143,-.438),.025,9)
            block('Stomp plate',RUB,(x,-.622,-.352),(.678,.013,.132),.004)
            for k in range(-2,3):
                block('Traction rib',WEL,(x,-.612,-.352+k*.024),(.638,.008,.009))
            for side in [-1,1]:
                bolt('Tread screw',(x+side*.229,-.665,-.35),(0,-1,0),.012,False)
                block('Wear strip',AL,(x+side*.182,-.649,-.424),(.259,.011,.002))
                beam('Support web',DK,(x,-.557,-.41),(x+side*.118,-.635,-.37),.018,.022)
def png(pixels):
    def chunk(k,data):return struct.pack('>I',len(data))+k+data+struct.pack('>I',zlib.crc32(k+data))
    ih=struct.pack('>IIBBBBB',len(pixels),1,8,2,0,0,0)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',ih)+chunk(b'IDAT',zlib.compress(b'\x00'+b''.join(pixels)))+chunk(b'IEND',b'')
def saveglb():
    # One sampler pair per asset, indexed by the shared finish ID. Three independently
    # instanced meshes. Pack authored split normals and omit unused tangents, UVs and rig.
    doc={'asset':{'version':'2.0','generator':'Sunlight | Primo quad'},'scene':0,'scenes':[{'nodes':[0,1]}],
         'nodes':[],'meshes':[],'bufferViews':[],'accessors':[],'images':[],
         'samplers':[{'magFilter':9728,'minFilter':9728,'wrapS':33071,'wrapT':33071}],
         'textures':[{'sampler':0,'source':i} for i in [0,1]],
         'materials':[{'name':'Primo | PBR finishes','pbrMetallicRoughness':{'baseColorTexture':{'index':0},'metallicRoughnessTexture':{'index':1}}}],
         'extras':{'meters':True,'motionSpace':'local','seatCenters':[[-.9,-2.965,.12],[-.3,-2.965,.12],[.3,-2.965,.12],[.9,-2.965,.12]],'openDegrees':102,'palette':surfaces}}
    buf=bytearray()
    def add(data,target=0):
        while len(buf)%4:buf.append(0)
        rec={'buffer':0,'byteOffset':len(buf),'byteLength':len(data)}
        if target:rec['target']=target
        doc['bufferViews'].append(rec);buf.extend(data)
        return len(doc['bufferViews'])-1
    def attr(rows,ty,fmt='f',target=34962):
        b=b''.join(struct.pack('<'+str(len(row))+fmt,*row) for row in rows)
        rec={'bufferView':add(b,target),'componentType':5126 if fmt=='f' else 5123,'count':len(rows),'type':ty}
        if ty=='VEC3' or ty=='SCALAR':
            actual=list(struct.iter_unpack('<'+str(len(rows[0]))+fmt,b))
            rec.update(min=[min(a) for a in zip(*actual)],max=[max(a) for a in zip(*actual)])
        doc['accessors'].append(rec);return len(doc['accessors'])-1
    for arr in [[bytes.fromhex(i[1]) for i in surfaces],[bytes((255,round(i[3]*255),round(i[2]*255))) for i in surfaces]]:
        doc['images'].append({'mimeType':'image/png','bufferView':add(png(arr))})
    tris=0;nv=0
    for mi,group in enumerate(['grip','body','restraint']):
        node={'mesh':mi,'name':group}
        if group=='body':node['children']=[2]
        if group=='restraint':node['translation']=[0,-2.48,.36]
        doc['nodes'].append(node)
        coords=[];normals=[];tex=[];index=[];seen={}
        for mo,ob,mat in objects:
            if group!=mo:continue
            data=ob.data; data.calc_loop_triangles()
            cn=data.corner_normals
            for tri in data.loop_triangles:
                for k in tri.loops:
                    pos=G(data.vertices[data.loops[k].vertex_index].co)
                    normal=G(cn[k].vector.normalized())
                    assert all(math.isfinite(f) for f in pos+normal) and V(normal).length>.999
                    key=tuple(round(f,6) for f in pos+normal)+(mat,)
                    if key not in seen:
                        seen[key]=len(coords);coords.append(pos);normals.append(normal);tex.append(((mat+.5)/len(surfaces),.5))
                    index.append((seen[key],))
        prim={'attributes':{'POSITION':attr(coords,'VEC3'),'NORMAL':attr(normals,'VEC3'),'TEXCOORD_0':attr(tex,'VEC2')},'indices':attr(index,'SCALAR','H',34963),'material':0}
        doc['meshes'].append({'name':group,'primitives':[prim]})
        tris+=len(index)//3;nv+=len(coords)
    doc['animations']=[{'name':'Raise bar','samplers':[{'input':attr([(0.,),(1.5,)],'SCALAR','f',0),'output':attr([(0.,0.,0.,1.),(sin(radians(51)),0.,0.,cos(radians(51)))],'VEC4','f',0),'interpolation':'LINEAR'}],'channels':[{'sampler':0,'target':{'node':2,'path':'rotation'}}]}]
    while len(buf)%4:buf.append(0)
    doc['buffers']=[{'byteLength':len(buf)}]
    raw=json.dumps(doc,separators=(',',':')).encode()
    raw+=b' '*(-len(raw)%4)
    blob=struct.pack('<4sIIII',b'glTF',2,28+len(raw)+len(buf),len(raw),0x4E4F534A)+raw+struct.pack('<II',len(buf),0x004E4942)+buf
    file=OUT/('Primo.glb' if D else 'Primo-far.glb');file.write_bytes(blob)
    print(file.name,'triangles',tris,'vertices',nv,'bytes',len(blob),flush=True)
def animate():
    arm=roots['restraint']
    for f,angle in [(1,0),(18,0),(54,102),(72,102),(108,0),(120,0)]:
        arm.rotation_euler.x=radians(angle);arm.keyframe_insert(data_path='rotation_euler',index=0,frame=f)
    arm.rotation_euler.x=0
    scene.frame_set(1)
for det in [True,False]:
    init(det);build();saveglb();animate()
    if not det: col.hide_render=True;col.hide_viewport=True
    else:near_col=col;near_roots=roots
for f,label in [(1,'Riding'),(18,'Lift'),(54,'Stowed'),(72,'Lower'),(108,'Closed')]:
    scene.timeline_markers.new(label,frame=f)
# Studio. Procedural rope, softbox lighting and a seamless, softly shadowed floor.
D=True;motion='grip'
rod('Haul rope • core',DK,(0,3,-15),(0,3,15),.022,12,decor=True)
for k in range(6):
    rows=[]
    for j in range(1201):
        z=-12+.02*j
        a=2*pi*(z/.27+k/6)
        rows.append([(.020*cos(a)+.0098*cos(q*pi/3),3+.020*sin(a)+.0098*sin(q*pi/3),z) for q in range(6)])
    rings('Helical strand',NUT if k%2 else DK,rows,True,True,True)
def aim(ob,pt):
    ob.rotation_euler=(V(pt)-ob.location).to_track_quat('-Z','Y').to_euler()
def camera(name,eye,focus,lens=65):
    data=bpy.data.cameras.new(name);data.lens=lens
    ob=link(bpy.data.objects.new(name,data),studio);ob.location=eye;aim(ob,focus);return ob
scene.camera=camera('01 | Three-quarter',(4.95,8.55,1.31),(0,-.08,-1.8),74)
camera('02 | Side inspection',(-8,2.9,-.55),(0,-.13,-1.78),61)
camera('03 | Upholstery',(-2.37,4.18,-1.35),(0,0,-2.73),57)
camera('04 | Clamp',(-1.21,1.72,.52),(0,0,-.145),79)
def area(name,position,power,size,color,at=(0,0,-1.9),ysize=None):
    lt=bpy.data.lights.new(name,'AREA');lt.energy=power;lt.color=color
    lt.shape='RECTANGLE';lt.size=size;lt.size_y=ysize or size
    ob=link(bpy.data.objects.new(name,lt),studio);ob.location=position;aim(ob,at)
area('Key • sunlit snow',(4.1,3.2,3.5),900,4.5,(1,.90,.76))
area('Strip • cool edge',(-3.9,-2.0,1.25),1120,1.3,(.68,.82,1),ysize=5)
area('Soft fill',(-2.7,4.1,-.6),375,4,(.89,.94,1))
area('Seat seam light',(2.3,-3,-1),340,2.5,(.84,.91,1))
world=scene.world.node_tree
bg=world.nodes.get('Background')
env=world.nodes.new('ShaderNodeTexEnvironment')
env.image=bpy.data.images.load(str(Path(bpy.utils.system_resource('DATAFILES'))/'studiolights/world/studio.exr'))
env.image.pack();env.location=(-390,0)
world.links.new(env.outputs[0],bg.inputs['Color']);bg.inputs['Strength'].default_value=.52
bpy.ops.mesh.primitive_plane_add(size=500,location=(0,0,-4.18))
floor=bpy.context.object;floor.name='Studio • snow grey'
for c in list(floor.users_collection):c.objects.unlink(floor)
studio.objects.link(floor)
m=bpy.data.materials.new('Glacier grey');m.diffuse_color=linear('a6bece');m.use_nodes=True
m.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value=m.diffuse_color
m.node_tree.nodes.get('Principled BSDF').inputs['Roughness'].default_value=.92
floor.data.materials.append(m)
for ob in studio.objects:
    if ob.type in {'LIGHT','CAMERA'} or ob==floor:ob.hide_set(True)
bpy.ops.object.select_all(action='DESELECT')
bpy.context.view_layer.objects.active=near_roots['restraint']
for screen in bpy.data.screens:
    for a in screen.areas:
        if a.type=='VIEW_3D':
            sp=a.spaces.active;sp.overlay.show_overlays=False;sp.shading.type='SOLID'
            sp.shading.color_type='MATERIAL';sp.shading.light='STUDIO';sp.shading.studio_light='paint.sl'
            sp.shading.show_cavity=True;sp.shading.cavity_type='WORLD'
            rd=sp.region_3d;rd.view_location=(0,-.09,-1.8);rd.view_distance=6.65
            rd.view_rotation=scene.camera.rotation_euler.to_quaternion();rd.view_perspective='ORTHO'
scene.frame_set(1)
scene['Guide']='Space plays the restraint. Frames 1 and 54 show riding and loading. Select the Near Safety bar empty to rotate around local X.'
scene['Lighting']='studio.exr, Greg Zaal / Poly Haven (CC0), bundled with Blender. Studio and rope omitted from the GLBs.'
scene['Design']='Original Primo interpretation. Uses the Sunlight Sim rider and pivot measurements. Not an engineering model.'
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'Primo.blend'),compress=True)
if '--preview' in sys.argv:
    scene.render.resolution_percentage=55;scene.cycles.samples=6
    scene.render.filepath=str(OUT/'draft.png');bpy.ops.render.render(write_still=True)
