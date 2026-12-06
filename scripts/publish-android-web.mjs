import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {packAndroidWeb} from './pack-android-web.mjs';
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export function publishAndroidWeb({root=projectRoot,output=join(root,'public/__vault_update__')}={}){
  const temp=mkdtempSync(join(tmpdir(),'vault-publish-'));
  try{
    const bundle=packAndroidWeb({root,output:temp});
    const target=join(output,String(bundle.versionCode));
    const manifest={format:1,versionCode:bundle.versionCode,versionName:bundle.versionName,prefix:bundle.prefix,assets:bundle.assets};
    rmSync(output,{recursive:true,force:true});mkdirSync(target,{recursive:true});
    for(const [name,asset] of Object.entries(bundle.assets)){
      const folder=join(target,asset.sha256);mkdirSync(folder,{recursive:true});writeFileSync(join(folder,name),readFileSync(join(bundle.directory,name)));
    }
    writeFileSync(join(target,'manifest.json'),JSON.stringify(manifest)+'\n');
    return manifest;
  }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  console.log('Published UI manifest for Android '+publishAndroidWeb().versionCode);
}
