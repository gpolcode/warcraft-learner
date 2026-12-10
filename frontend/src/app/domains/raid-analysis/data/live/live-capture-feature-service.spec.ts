import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipRoll, ClipWindow, Segment, LiveCaptureFeatureService } from './live-capture-feature-service';
import { ClipAnchor } from '../capture/capture.models';
import { TestBed } from '@angular/core/testing';
import { WCL_TRANSPORT } from '../wcl/wcl-transport';
import { DATA_FILE_TRANSPORT } from '../data-files/data-file-transport';
import { wclReport } from '../../../../../testing/builders/wcl-fixtures';

TestBed.configureTestingModule({ providers: [
  { provide: WCL_TRANSPORT, useValue: {} },
  { provide: DATA_FILE_TRANSPORT, useValue: { readJson: () => new Promise(() => undefined) } },
] });
const svc = TestBed.inject(LiveCaptureFeatureService);
TestBed.resetTestingModule();

const REPORT_START_MS = 1_700_000_000_000;
const FIGHT_START_MS = 60_000;
const WINDOW_TIME_S = 10;
const WINDOW_LENGTH_S = 6;
const ROLL: ClipRoll = { preMs: 5_000, postMs: 5_000 };

/** A blob-less segment stub - the pure fns only read the wall-clock bounds. */
function seg(startMs: number, endMs: number): Segment {
  return { start: startMs, end: endMs, blob: new Blob([]) };
}

function anchor(over: Partial<ClipAnchor> = {}): ClipAnchor {
  return { timeS: WINDOW_TIME_S, windowLengthS: WINDOW_LENGTH_S, key: 'w0', ...over };
}

describe('absoluteWindowStart', () => {
  it('adds the fight offset and the bench offset onto the report clock', () => {
    expect(svc['absoluteWindowStart'](REPORT_START_MS, FIGHT_START_MS, WINDOW_TIME_S)).toBe(REPORT_START_MS + 60_000 + 10_000);
  });

  it('maps offset 0 to the fight start on the report clock', () => {
    expect(svc['absoluteWindowStart'](REPORT_START_MS, FIGHT_START_MS, 0)).toBe(REPORT_START_MS + FIGHT_START_MS);
  });
});

describe('buildClipWindow', () => {
  it('widens the window by pre/post roll around its absolute span', () => {
    const absStart = REPORT_START_MS + FIGHT_START_MS + WINDOW_TIME_S * 1000;
    const window = svc['buildClipWindow'](REPORT_START_MS, FIGHT_START_MS, anchor(), ROLL);
    expect(window.fromMs).toBe(absStart - ROLL.preMs);
    expect(window.toMs).toBe(absStart + WINDOW_LENGTH_S * 1000 + ROLL.postMs);
  });

  it('carries the window key through unchanged', () => {
    expect(svc['buildClipWindow'](REPORT_START_MS, FIGHT_START_MS, anchor({ key: 'def3' }), ROLL).key).toBe('def3');
  });
});

describe('clipWindowFor', () => {
  // The default pull starts at the report's own start.
  const absStart = REPORT_START_MS + WINDOW_TIME_S * 1000;

  function clipWindow(over: Partial<ClipAnchor> = {}): ClipWindow {
    const [fight] = wclReport({ startTimeMs: REPORT_START_MS }).fights;
    assert.exists(fight);
    return svc['clipWindowFor'](anchor(over), { reportStartTime: REPORT_START_MS, fight });
  }

  it('rolls a window clip on both sides of its span, so a clock drift still shows the window', () => {
    const window = clipWindow();
    expect(window.fromMs).toBe(absStart - ROLL.preMs);
    expect(window.toMs).toBe(absStart + WINDOW_LENGTH_S * 1000 + ROLL.postMs);
  });

  it('rolls a point clip by the same amount on both sides of its moment', () => {
    const window = clipWindow({ windowLengthS: 0 });
    expect(window.fromMs).toBe(absStart - ROLL.preMs);
    expect(window.toMs).toBe(absStart + ROLL.postMs);
  });
});

describe('fullPullWindow', () => {
  const FIGHT_END_MS = FIGHT_START_MS + 5 * 60 * 1000;

  it('spans the whole fight on the report clock', () => {
    const window = svc['fullPullWindow'](REPORT_START_MS, FIGHT_START_MS, FIGHT_END_MS);
    expect(window.fromMs).toBe(REPORT_START_MS + FIGHT_START_MS);
    expect(window.toMs).toBe(REPORT_START_MS + FIGHT_END_MS);
  });

  it('keys the window so its clip is distinct from any bench window', () => {
    expect(svc['fullPullWindow'](REPORT_START_MS, FIGHT_START_MS, FIGHT_END_MS).key).toBe('full-pull');
  });
});

describe('download filenames', () => {
  const PULL_LABEL = 'Boss - Wipe #3 - 4:12';
  const CLIP_FROM_S = 36;
  const CLIP_TO_S = 42;
  // A cast 2s into the pull with 5s pre-roll starts its clip 3s before the pull.
  const PRE_PULL_FROM_S = -3;
  const PRE_PULL_TO_S = 7;
  const PAST_MINUTE_FROM_S = 65;
  const PAST_MINUTE_TO_S = 71.9;

  it('names the full pull after the pull as the dropdown shows it, with no time range', () => {
    expect(svc['fullPullFilename'](PULL_LABEL)).toBe('Boss - Wipe #3 - 4:12.webm');
  });

  it('appends the clip time range to the pull name', () => {
    expect(svc['clipFilename'](PULL_LABEL, CLIP_FROM_S, CLIP_TO_S)).toBe('Boss - Wipe #3 - 4:12 - 0:36-0:42.webm');
  });

  it('starts a clip whose pre-roll reaches before the pull at the pull start', () => {
    expect(svc['clipFilename'](PULL_LABEL, PRE_PULL_FROM_S, PRE_PULL_TO_S)).toBe('Boss - Wipe #3 - 4:12 - 0:00-0:07.webm');
  });

  it('writes minutes past the first and drops fractional seconds', () => {
    expect(svc['clipFilename'](PULL_LABEL, PAST_MINUTE_FROM_S, PAST_MINUTE_TO_S)).toBe('Boss - Wipe #3 - 4:12 - 1:05-1:11.webm');
  });
});

describe('selectSegments', () => {
  const window: ClipWindow = { fromMs: 100, toMs: 200, key: 'w0' };

  it('returns only the segments overlapping the window, sorted by start', () => {
    const before = seg(0, 90);
    const overlapLeft = seg(50, 150);
    const inside = seg(150, 180);
    const after = seg(210, 260);
    const selected = svc['selectSegments']([after, inside, overlapLeft, before], window);
    expect(selected).toEqual([overlapLeft, inside]);
  });

  it('excludes a segment that only touches the window edge (strict overlap)', () => {
    const endsAtStart = seg(0, 100); // end == fromMs
    const startsAtEnd = seg(200, 300); // start == toMs
    expect(svc['selectSegments']([endsAtStart, startsAtEnd], window)).toEqual([]);
  });

  it('returns [] when nothing overlaps', () => {
    expect(svc['selectSegments']([], window)).toEqual([]);
  });
});

describe('segmentSeekOffset', () => {
  const window: ClipWindow = { fromMs: 12_000, toMs: 20_000, key: 'w0' };

  it('is the seconds from the first segment start to the window start', () => {
    // window starts 2s into a segment that began at 10_000
    expect(svc['segmentSeekOffset'](window, seg(10_000, 13_000))).toBe(2);
  });

  it('clamps to 0 when the window starts before the first segment', () => {
    expect(svc['segmentSeekOffset'](window, seg(13_000, 16_000))).toBe(0);
  });

  it('is 0 when there is no first segment', () => {
    expect(svc['segmentSeekOffset'](window, undefined)).toBe(0);
  });
});

describe('interSegmentGapMs', () => {
  it('sums the wall-clock gaps between consecutive segments (the recorder restarts)', () => {
    // 100ms lost between segments 0 and 1, 50ms between 1 and 2.
    expect(svc['interSegmentGapMs']([seg(0, 3_000), seg(3_100, 6_100), seg(6_150, 9_150)])).toBe(150);
  });

  it('is 0 for back-to-back segments', () => {
    expect(svc['interSegmentGapMs']([seg(0, 3_000), seg(3_000, 6_000)])).toBe(0);
  });

  it('is 0 for a single segment and for none', () => {
    expect(svc['interSegmentGapMs']([seg(0, 3_000)])).toBe(0);
    expect(svc['interSegmentGapMs']([])).toBe(0);
  });
});

describe('segmentsCover', () => {
  it('is true when a segment overlaps the span', () => {
    expect(svc['segmentsCover']([seg(100, 200)], 150, 300)).toBe(true);
  });

  it('is false when every segment is disjoint from the span (report not recorded here)', () => {
    expect(svc['segmentsCover']([seg(100, 200)], 500, 900)).toBe(false);
  });

  it('is false for an empty buffer', () => {
    expect(svc['segmentsCover']([], 0, 1_000)).toBe(false);
  });
});

describe('saveSegments', () => {
  const FILENAME = 'full-pull.webm';

  it('reports no footage when the buffer rolled past the window', async () => {
    expect(await svc['saveSegments']([], FILENAME)).toBe('no-footage');
  });

  it('reports a failure when the buffered footage will not remux', async () => {
    expect(await svc['saveSegments']([new Blob(['not webm'])], FILENAME)).toBe('failed');
  });
});

describe('downloadFullPull', () => {
  it('reports no footage while no fight is prepared, rather than saving an empty file', async () => {
    expect(await svc.downloadFullPull()).toBe('no-footage');
  });
});

describe('statusText', () => {
  const POLL_S = 12;

  function setup(): LiveCaptureFeatureService {
    TestBed.configureTestingModule({ providers: [LiveCaptureFeatureService] });
    return TestBed.inject(LiveCaptureFeatureService);
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('mirrors a plain status message while no poll is scheduled', () => {
    const service = setup();
    service.setStatus('Checking for new pulls…');
    expect(service.statusText()).toBe('Checking for new pulls…');
  });

  it('counts down to the scheduled poll in real time', () => {
    const service = setup();
    service.scheduleNextPollIn(POLL_S);
    expect(service.statusText()).toBe('Next update in 12s');

    vi.advanceTimersByTime(5_000);
    expect(service.statusText()).toBe('Next update in 7s');

    vi.advanceTimersByTime(7_000);
    expect(service.statusText()).toBe('Next update in 0s');
  });

  it('drops the countdown once a new status message replaces it', () => {
    const service = setup();
    service.scheduleNextPollIn(POLL_S);
    vi.advanceTimersByTime(5_000);

    service.setStatus('Updated 1:00:00 PM - Boss');

    expect(service.statusText()).toBe('Updated 1:00:00 PM - Boss');
  });
});
