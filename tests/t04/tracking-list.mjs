import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Reuse the actual recovered generations before adding catalog-only page fixtures.
export async function checkTrackingLists({db,base,token,setRead,size}) {
  const run = 'artifacts/list?run_id=run1';
  const model = 'logged-models/m/artifacts/directories';
  const read = (path, bearer=token, method='GET') => fetch(base+'/api/2.0/mlflow/'+path,{
    method, headers:{authorization:'Bearer '+bearer}, redirect:'error',
  });
  const list = async path => {
    const response = await read(path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    return response.json();
  };
  const root = 'mlflow-artifacts:/experiments/alpha/runs/run1/artifacts';
  assert.deepEqual(await list(run),{root_uri:root,files:[
    {path:'model',is_dir:true},{path:'ordinary',is_dir:true},
  ]});
  assert.deepEqual(await list('artifacts/list?run_uuid=run1&path=ordinary'),{root_uri:root,
    files:[{path:'ordinary/report.html',is_dir:false,file_size:size}]});
  assert.deepEqual(await list(model),{root_uri:root+'/model',
    files:[{path:'report.html',is_dir:false,file_size:size}]});
  assert.deepEqual(await list(model+'?artifact_directory_path=empty'),{root_uri:root+'/model',files:[]});
  for (const invalid of [run+'&path=../model',run+'&run_uuid=run2',run+'&run_id=run2',
      model+'?model_id=other',model+'?artifact_directory_path=%2Fordinary',model+'?path=ordinary']) {
    assert.equal((await read(invalid)).status,400);
  }
  assert.equal((await read(run,'short')).status,401);
  assert.equal((await read('artifacts/list?run_id=run2')).status,404);
  assert.equal((await read(model,token,'DELETE')).status,404);

  // Include an older available generation hidden by a tombstone, an in-flight
  // replacement and a similarly named sibling directory outside the model.
  await db.prepare(`WITH RECURSIVE nums(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM nums WHERE i<100)
    INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state,size)
    SELECT 'f'||i,'alpha','run1','model/paged/'||printf('%03d',i),'k'||i,1,'available',i FROM nums`).run();
  for (const [id,path,state] of [['old','model/paged/gone','available'],['new','model/paged/gone','purged'],
    ['next','model/paged/100','uploading'],['sibling','model-other/paged/private','available']]) {
    await db.prepare(`INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state,size)
      VALUES (?,'alpha','run1',?,?,1,?,123)`).bind(id,path,id,state).run();
  }
  const neighbor=crypto.randomUUID();
  await db.prepare("INSERT INTO credentials VALUES ('neighbor',?,0,unixepoch()+300)")
    .bind(createHash('sha256').update(neighbor).digest('hex')).run();
  await db.prepare("INSERT INTO permissions VALUES ('neighbor','alpha','read')").run();
  for (const [url,prefix] of [[model+'?artifact_directory_path=paged','paged/'],[run+'&path=model/paged','model/paged/']]) {
    const page=await list(url);
    assert.deepEqual(page.files,Array.from({length:100},(_,i)=>({
      path:prefix+String(i).padStart(3,'0'),is_dir:false,file_size:i,
    })));
    assert.ok(page.next_page_token);
    const cursor='&page_token='+encodeURIComponent(page.next_page_token);
    const next=url+cursor;
    const final=await list(next);
    assert.deepEqual(final.files,[{path:prefix+'100',is_dir:false,file_size:100}]);
    assert.equal(final.next_page_token,undefined);
    assert.equal((await read(next+'x')).status,400);
    assert.equal((await read(next,neighbor)).status,400);
    assert.equal((await read(run+cursor)).status,400);
    await setRead(false);
    try {
      const denied=await read(next);
      const unknown=await read('artifacts/list?run_id=unknown');
      assert.equal(denied.status,404);
      assert.equal(unknown.status,404);
      assert.deepEqual(await denied.json(),await unknown.json());
    } finally { await setRead(true); }
    assert.deepEqual(await list(next),final);
  }
  console.log('PASS authorized run and logged-model listings, two pages, tombstones, withdrawal and recovery');
}
