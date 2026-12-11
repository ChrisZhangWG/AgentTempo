import test from 'node:test';
import assert from 'node:assert/strict';
import {projectCarryGeometry} from '../app/lib/project-carry.ts';

test('carried surface transforms continuously between its original card and a compact folder',()=>{
  const card=projectCarryGeometry(344,246,160,0,300,200);
  const folder=projectCarryGeometry(344,246,160,1,300,200);
  const half=projectCarryGeometry(344,246,160,.5,300,200);
  assert.equal(card.width,344);assert.equal(card.height,246);assert.equal(card.scaleX,1);
  assert.equal(folder.width,160);assert.equal(folder.height,38);
  assert.equal(half.width,(card.width+folder.width)/2);
  assert.equal(half.height,(card.height+folder.height)/2);
  assert.equal(folder.scaleX*344,160);assert.equal(folder.scaleY*246,38);
  assert.deepEqual(projectCarryGeometry(344,246,160,-1,300,200),card);
  assert.deepEqual(projectCarryGeometry(344,246,160,2,300,200),folder);
});

test('the pointer remains over the carried object at narrow and wide card sizes',()=>{
  for(const width of [160,276,344,480])for(const progress of [0,.2,.5,.8,1]){
    const g=projectCarryGeometry(width,246,128,progress,700,300);
    assert.ok(g.left<=700 && g.left+g.width>=700);
    assert.ok(g.top<=300 && g.top+g.height>=300);
    assert.ok(g.scaleX>0 && g.scaleY>0);
  }
});
