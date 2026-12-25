// The live tests create sample records, so they never run against real ones. See docs/real-and-demo.md.
export default async function refuseReal(config){
  if(!process.env.ICI_LIVE_API)return;
  const response=await fetch(`${config.projects[0].use.baseURL}/api/public/environment`);
  if(response.status===401||response.status===404)return; // a release from before the mark
  if(!response.ok||(await response.json()).environment!=='demo')throw new Error('The backend holds real records or does not answer. Nothing was changed.');
}
