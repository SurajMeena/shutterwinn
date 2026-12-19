import { useState } from 'react';
import lake from './lake.jpg';

const frames = [
  ['28% 50%', 1.45, 'saturate(.65)'],
  ['65% 50%', 1, 'none'],
  ['88% 85%', 1.65, 'sepia(.23)'],
];

export default function KeeperSample() {
  const [pick, setPick] = useState(1);
  function photo(index) {
    const [position, scale, filter] = frames[index];
    return <img src={lake} alt="" style={{ objectPosition: position, transformOrigin: position, transform: `scale(${scale})`, filter }} />;
  }
  return <aside className="sample" aria-label="Sample photo comparison">
    {photo(pick)}
    <div className="sample-tag">Sample burst</div>
    <div className="sample-strip" role="group" aria-label="Choose a sample keeper">
      {frames.map((_, index) => <button key={index} type="button"
        aria-label={`Keep sample ${index + 1}`} aria-pressed={pick === index}
        onClick={() => setPick(index)}>{photo(index)}</button>)}
    </div>
  </aside>;
}
