import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {packAndroidWeb} from './pack-android-web.mjs';
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export function publishAndroidWeb({root=projectRoot,output=join(root,'public/__vault_update__')}={}){
  const temp=mkdtempSync(join(tmpdir(),'vault-publish-'));
  try{
    const current=packAndroidWeb({root,output:temp});
    rmSync(output,{recursive:true,force:true});mkdirSync(output,{recursive:true});
    const publish=bundle=>{
      const target=join(output,String(bundle.versionCode));
      const manifest={format:1,versionCode:bundle.versionCode,versionName:bundle.versionName,prefix:bundle.prefix,uiVersion:bundle.uiVersion,uiRevision:bundle.uiRevision,assets:bundle.assets};
      mkdirSync(target,{recursive:true});
      for(const [name,asset] of Object.entries(bundle.assets)){
        const folder=join(target,asset.sha256);mkdirSync(folder,{recursive:true});writeFileSync(join(folder,name),readFileSync(join(bundle.directory,name)));
      }
      writeFileSync(join(target,'manifest.json'),JSON.stringify(manifest)+'\n');return manifest;
    };
    const manifest=publish(current);
    // Alpha 17 changes only the public UI delivery. Keep the UI compatible
    // with Alpha 16 and publish its original version-scoped namespace too.
    for(const [code,name] of [[16,'1.0.0-alpha.16'],[17,'1.0.0-alpha.17'],[18,'1.0.1'],[19,'1.0.2']])if(code<current.versionCode)publish(packAndroidWeb({root,output:temp,nativeVersionCode:code,nativeVersionName:name}));
    return manifest;
  }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  console.log('Published UI manifest for Android '+publishAndroidWeb().versionCode);
}
