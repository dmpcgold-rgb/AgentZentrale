const fs=require('node:fs');
module.exports=({config})=>{
  const file=process.env.DESK_GOOGLE_SERVICES_FILE;
  if(!file)return config;
  let credentials;
  try { credentials=JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { throw Error('Could not read the optional Firebase Android configuration.'); }
  if(!credentials.project_info?.project_id||!credentials.project_info?.project_number||
    !credentials.client?.some(c=>c?.client_info?.android_client_info?.package_name===config.android.package))
    throw Error('Firebase Android configuration does not match the app package.');
  return {...config,android:{...config.android,googleServicesFile:file},
    extra:{...config.extra,deskNativeFcm:true}};
};
