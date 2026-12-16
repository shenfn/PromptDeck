import type {WheelFunction} from "./types";
const paths={
switch:'M7 3v18M3 7l4-4 4 4M17 21V3m-4 14 4 4 4-4',
folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
note:'M14 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9M17 3a2.12 2.12 0 0 1 3 3L11 15l-4 1 1-4Z',
todo:'M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M7 11l4 4L21 5',
home:'M3 10l9-7 9 7v10H3ZM9 20v-7h6v7',
inbox:'M3 13l3-9h12l3 9v7H3ZM3 13h5l2 3h4l2-3h5',
cmd:'M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3Z',
file:'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h5',
close:'M6 6l12 12M18 6 6 18',
sun:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
reset:'M3 12a9 9 0 1 0 3-7L3 8m0-6v6h6',
search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
ring:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v5m0 8v5M3 12h5m8 0h5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
arrow:'M5 12h14m-6-6 6 6-6 6'
};
const keys: Record<WheelFunction|"ring",keyof typeof paths> = {
 "switch-project":"switch","project-docs":"folder",note:"note",todo:"todo",workbench:"home",tray:"inbox",
 prompts:"cmd",handoff:"file",composer:"arrow",search:"search",manager:"home",ring:"ring"
};
export function OrbitIcon({name}:{name:WheelFunction|"ring"}){
 return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={paths[keys[name]]}/></svg>
}
