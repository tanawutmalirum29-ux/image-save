import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,renameSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const ASSETS=Object.freeze(['index.html','app.js','gallery-cache.js','transfer.js','offline.js','style.css','manifest.webmanifest','icon-192.png','icon-512.png']);
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const revisionMarker=/<meta name="vault-ui-revision" content="[^"]*">/;
export function stampUiHtml(html,revision){
    if(!revisionMarker.test(html))throw Error('UI revision marker missing');
    return html.replace(revisionMarker,'<meta name="vault-ui-revision" content="'+revision+'">');
}
export function uiIdentity(files){
    const html=files.get('index.html').toString('utf8');
    const uiVersion=html.match(/<meta name="vault-ui-version" content="([a-zA-Z0-9.-]{1,40})">/)?.[1];
    if(!uiVersion)throw Error('UI version marker missing');
    const digest=createHash('sha256');
    for(const name of ASSETS){
        const bytes=files.get(name);
        digest.update(name).update('\0').update(name==='index.html'?stampUiHtml(bytes.toString('utf8'),'dev'):bytes);
    }
    return {uiVersion,uiRevision:digest.digest('hex').slice(0,12)};
}

/** The APK contains public UI only. It never bundles API responses, secrets or private media. */
export function packAndroidWeb({root=projectRoot,output=join(root,'android/app/build/generated/vaultAssets'),nativeVersionCode,nativeVersionName}={}){
    const properties=readFileSync(join(root,'android/version.properties'),'utf8');
    const versionCode=nativeVersionCode??Number(properties.match(/^VERSION_CODE=(\d+)\s*$/m)?.[1]);
    const versionName=nativeVersionName??properties.match(/^VERSION_NAME=([^\r\n]+)$/m)?.[1]?.trim();
    if(!Number.isSafeInteger(versionCode)||versionCode<1||!versionName)throw Error('Invalid Android version.properties');
    const prefix='/__vault_app__/'+versionCode+'/';
    // Read everything before replacing a previous output; a missing dependency fails the build.
    const files=new Map(ASSETS.map(name=>[name,readFileSync(join(root,'public',name))]));
    const identity=uiIdentity(files);
    const html=stampUiHtml(files.get('index.html').toString('utf8'),identity.uiRevision).replace('<meta name="vault-apk-version" content="">','<meta name="vault-apk-version" content="'+versionName+'">').replace(/\b(src|href)=(['"])(\/[^'"\s]*)\2/g,(match,attr,quote,path)=>{
        const name=path.slice(1);
        if(!ASSETS.includes(name))throw Error('Unbundled static dependency: '+path);
        return attr+'='+quote+prefix+name+quote;
    });
    files.set('index.html',Buffer.from(html));
    const manifest=JSON.parse(files.get('manifest.webmanifest').toString('utf8'));
    manifest.id=prefix;manifest.scope=prefix;manifest.start_url=prefix+'index.html';
    for(const icon of manifest.icons||[]){
        const name=icon.src.replace(/^\//,'');
        if(!ASSETS.includes(name))throw Error('Unbundled manifest icon: '+icon.src);
        icon.src=prefix+name;
    }
    files.set('manifest.webmanifest',Buffer.from(JSON.stringify(manifest,null,2)+'\n'));
    const metadata={versionCode,versionName,prefix,...identity,assets:Object.fromEntries([...files].map(([name,bytes])=>[name,{bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]))};
    mkdirSync(output,{recursive:true});
    const stage=mkdtempSync(join(output,'.vault-shell-'));
    try{
        for(const [name,bytes] of files)writeFileSync(join(stage,name),bytes);
        writeFileSync(join(stage,'bundle.json'),JSON.stringify(metadata,null,2)+'\n');
        const destination=join(output,'vault-shell');
        rmSync(destination,{recursive:true,force:true});renameSync(stage,destination);
        return {...metadata,directory:destination};
    }catch(error){rmSync(stage,{recursive:true,force:true});throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
    const args=process.argv.slice(2);
    if(args.length!==0&&(args.length!==2||args[0]!=='--output'))throw Error('Usage: node scripts/pack-android-web.mjs [--output directory]');
    const packed=packAndroidWeb(args.length?{output:resolve(args[1])}:{});
    console.log('Bundled APK UI '+packed.versionName+' at '+packed.prefix+' ('+ASSETS.length+' assets)');
}
