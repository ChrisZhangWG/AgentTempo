import test from 'node:test';
import assert from 'node:assert/strict';
import {findProjects} from '../app/lib/project-find.ts';

test('project-name find ranks exact, prefix and partial matches without changing saved order',()=>{
  const projects=[{id:'a',title:'Other Obsidian tools'},{id:'b',title:'Obsidian Archive'},{id:'c',title:'Obsidian'},{id:'d',title:'Unrelated'}];
  const before=structuredClone(projects);
  assert.deepEqual(findProjects(projects,'obsidian').map(p=>p.id),['c','b','a']);
  assert.deepEqual(projects,before);
});
test('Chinese names, fullwidth input, multiple words and separator variations locate the correct projects',()=>{
  const projects=[{id:'a',title:'HA-MIC Performance Measurement'},{id:'b',title:'住建部调研'},{id:'c',title:'GitHub'},{id:'d',title:'New project'}];
  assert.deepEqual(findProjects(projects,'ｈａ　ＭＩＣ').map(p=>p.id),['a']);
  assert.deepEqual(findProjects(projects,'住建部').map(p=>p.id),['b']);
  assert.deepEqual(findProjects(projects,'git hub').map(p=>p.id),['c']);
  assert.deepEqual(findProjects(projects,'new-project').map(p=>p.id),['d']);
});
test('empty and unmatched input never pick an unrelated project; ties retain the supplied order and IDs',()=>{
  const projects=[{id:'second',title:'Project notes'},{id:'first',title:'Project notes'}];
  assert.deepEqual(findProjects(projects,''),[]);
  assert.deepEqual(findProjects(projects,'not found'),[]);
  assert.deepEqual(findProjects(projects,'project').map(p=>p.id),['second','first']);
});
