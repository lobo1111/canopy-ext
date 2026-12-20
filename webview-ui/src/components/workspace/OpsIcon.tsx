const paths = {
  plus: "M12 4v16M4 12h16",
  enqueue: "M4 6h16M4 12h9M4 18h9M14 15l5-3-5-3v6",
  eye: "M1 12Q12 -4 23 12Q12 28 1 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  eyeOff: "M2 2l20 20M6 6Q3 8 1 12q5 8 11 8 3 0 6-2M9 4.5Q10 4 12 4q6 0 11 8-1 2-3 4M10 10a3 3 0 0 0 4 4",
  left: "M20 12H4m7-7-7 7 7 7",
  right: "M4 12h16m-7-7 7 7-7 7",
  remove: "M6 6l12 12M18 6 6 18",
  retry: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  start: "M6 4v16l13-8Z",
  stop: "M8 5v14M16 5v14",
  blocked: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M5 5l14 14",
  paused: "M8 5v14M16 5v14",
  awaiting_approval: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 12l3 3 5-6",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d={paths[name]}/>
  </svg>;
}
