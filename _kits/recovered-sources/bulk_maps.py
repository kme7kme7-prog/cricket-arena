"""Generate formal-engine maps once; timed separately from bulk execution."""
import argparse, hashlib, json, os, time
os.environ.setdefault('JAX_PLATFORMS', 'cpu')
import jax.numpy as jnp
import jax.random as random
import numpy as np
from generals.core.grid import generate_grid
from arena_local import GEN_PARAMS

p=argparse.ArgumentParser(); p.add_argument('--count',type=int,default=20); p.add_argument('--start',type=int,default=1000); p.add_argument('--out',required=True); a=p.parse_args()
if not 1 <= a.count <= 10000: p.error('count must be 1..10000')
t=time.perf_counter(); maps=[]
for seed in range(a.start,a.start+a.count):
    grid=np.asarray(generate_grid(random.PRNGKey(seed),grid_dims=(15,15),pad_to=15,**GEN_PARAMS),dtype=int).tolist()
    maps.append({'seed':seed,'grid':grid})
doc={'generator':'generals-bots@954927f508aa47899019d66317cc313af3e9cc19','params':GEN_PARAMS,'maps':maps}
raw=json.dumps(doc,sort_keys=True,separators=(',',':')).encode(); open(a.out,'wb').write(raw)
print(json.dumps({'maps':len(maps),'seconds':time.perf_counter()-t,'sha256':hashlib.sha256(raw).hexdigest(),'out':a.out}))
