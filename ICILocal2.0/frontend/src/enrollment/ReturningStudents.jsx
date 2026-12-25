// Bulk re-enrollment: hold places for last term's students, then confirm the ones who arrive.
import { useState } from 'react';
import { Failure, useResource } from '../EnrollmentWorkspace.jsx';
import { TabList, TabPanel } from '../ui/components.jsx';
import ConfirmArrivals from './ConfirmArrivals.jsx';
import MoveToNewTerm from './MoveToNewTerm.jsx';
import './returning-students.css';

const tabs = [{ id: 'move', label: 'Move to a new term' }, { id: 'arrivals', label: 'Confirm arrivals' }];

export default function ReturningStudents() {
  const reference = useResource('/api/enrollment/reference-data');
  const [tab, setTab] = useState('move');
  // Leaving a tab while it saves would hide its results.
  const [busy, setBusy] = useState(false);
  // Counts the changes made under Confirm arrivals. Each one makes the list of the first tab out of date.
  const [changes, setChanges] = useState(0);
  return <section className="ret-screen" aria-labelledby="ret-title">
    <header className="ret-header"><h1 id="ret-title">Returning Students</h1></header>
    <Failure error={reference.error} reload={reference.reload} />
    {reference.loading && <p role="status">Loading terms and programs…</p>}
    {reference.data && <>
      <TabList label="Returning students" idBase="ret" tabs={tabs} value={tab} onChange={next => { if (!busy) setTab(next); }} />
      <TabPanel idBase="ret" id="move" active={tab === 'move'}><MoveToNewTerm reference={reference.data} changes={changes} busy={busy} setBusy={setBusy} /></TabPanel>
      {/* Loaded on opening, so it always includes the places just held. */}
      <TabPanel idBase="ret" id="arrivals" active={tab === 'arrivals'}>{tab === 'arrivals' && <ConfirmArrivals reference={reference.data} busy={busy} setBusy={setBusy} onChanged={() => setChanges(value => value + 1)} />}</TabPanel>
    </>}
  </section>;
}
