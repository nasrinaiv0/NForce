// Local, credential-free Playwright acceptance for the production web export.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const origin = 'http://127.0.0.1:8767';
const out = process.env.NFORCE_EVIDENCE || '/tmp/nforce-workspace';
fs.mkdirSync(out, {recursive:true});

(async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH || undefined});
  const errors = [];
  try {
    for (const width of [1440,390,320]) {
      const page = await browser.newPage({viewport:{width,height:width>600?940:844},locale:'en-US',reducedMotion:'reduce'});
      page.setDefaultTimeout(12000);
      await page.clock.install({time: new Date('2026-12-28T05:00:00Z')});
      page.on('pageerror', e=>{console.log(e.message);errors.push(e.message);});
      page.on('console', m=>{ if(m.type()==='error') errors.push(m.text()); });
      await page.route('**/*', async r=>{
        const url = new URL(r.request().url());
        if (url.origin!==origin) return r.abort();
        if (r.request().isNavigationRequest() && url.pathname!=='/') return r.fulfill({response:await r.fetch({url:origin+'/'})});
        return r.continue();
      });
      await page.addInitScript(() => localStorage.setItem('nforce.preferences.v2', JSON.stringify({
        backend:'live', persona:'supervisor',locale:'en',reduceMotion:true
      })));
      const snapshot = async name=>{
        await page.evaluate(()=>document.fonts.ready);
        await text(/Demo · Sample data only/).waitFor({state:'visible'});
        await page.screenshot({path:path.join(out, width+'-'+name+'.png')});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth+1),name+' overflow');
        assert.deepEqual(errors, []);
      };
      const button = name=>page.getByRole('button',{name,exact:typeof name==='string'}).last();
      const approvalRow=name=>page.getByRole('table',{name:'Approval requests',exact:true}).filter({visible:true}).last().getByRole('button',{name});
      const text = name=>page.getByText(name,{exact:typeof name==='string'}).last();
      const nav = async name=>{
        if (width<600) {
          await text('More').click();
          await page.waitForURL(/\/more\/?$/);
          await page.getByRole('button',{name:'Settings',exact:true}).last().waitFor();
          await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().endTime<1500).map(a=>a.finished.catch(()=>{}))));
        }
        await page.getByRole(width<600?'button':'link',{name:new RegExp('^'+name+'(,|$)')}).first().click();
      };
      await page.goto(origin, {waitUntil:'domcontentloaded'});
      await text(/Good (morning|afternoon|evening)/i).waitFor({timeout:30000});
      await text('Sam Okafor').waitFor();
      await snapshot('home');
      await text('My team').first().click();
      await button(/Jordan Lee, Customer Success Specialist/).waitFor();
      assert.equal(await button(/Lea Garcia, Billing/).count(),0);
      await snapshot('my-team');
      await button(/Jordan Lee, Customer Success Specialist/).click();
      await page.getByRole('tab',{name:'Payroll audits',exact:true}).last().waitFor();
      await snapshot('profile');
      await page.getByRole('tab',{name:'Payroll audits',exact:true}).last().click();
      await text('Verified').last().waitFor();
      await snapshot('profile-audit');
      assert.doesNotMatch(await page.locator('body').innerText(),/₱|Gross pay|Withholding|Net pay|Emergency contact/i);
      await page.getByRole('tab',{name:'Timesheets',exact:true}).last().click();
      await button(/^Mon,/).waitFor();
      await snapshot('profile-time');
      await page.getByRole('tab',{name:'Work',exact:true}).last().click();
      await button('New task').click();
      await page.getByPlaceholder('What needs doing?').fill('Review test coverage');
      await button('Save').click();
      await button(/Review test coverage, To do/).waitFor();
      await snapshot('profile-work');
      await nav('Approvals');
      await page.getByPlaceholder('Search people, types, dates…').waitFor();
      await snapshot('approvals');
      const fill = (label,value)=>page.getByLabel(label,{exact:true}).last().fill(value);
      const correctionRow=approvalRow(/Diego Ramos.*Correction/);
      await correctionRow.first().waitFor();
      const corrections=await correctionRow.count();
      await button('Filters').click();
      await fill('Name','Sam');
      await fill('Manager','Maya');
      await fill('From date','2026-12-24');
      await fill('To date','2026-12-21');
      assert.ok(await button('Apply filters').isDisabled());
      await fill('To date','2026-12-27');
      await snapshot('filters');
      await button('Apply filters').click();
      await button(/Sam Okafor.*Timesheet/).waitFor();
      await correctionRow.first().waitFor({state:'hidden'});
      assert.equal(await correctionRow.count(),0);
      await button('Filters').click();
      await button('Clear filters').click();
      await correctionRow.first().waitFor();
      assert.equal(await correctionRow.count(),corrections);
      assert.equal(await button('Endorse').count(),0);
      await button(/Sam Okafor.*Timesheet/).click();
      await button('Endorse').waitFor();
      await snapshot('approval-detail');
      await button('Endorse').click();
      await button(/Sam Okafor.*Timesheet/).waitFor({state:'hidden'});
      await nav('Timesheets');
      await button(/Jordan Lee, Customer Success/).waitFor();
      assert.equal(await button(/Lea Garcia/).count(),0);
      await snapshot('team');
      await button('Filters').click();
      await fill('Name','Jordan');
      await fill('Manager','Maya');
      await fill('Week containing','2026-12-24');
      await button('Apply filters').click();
      await button(/Sam Okafor, Customer Success/).waitFor({state:'hidden'});
      await button(/Jordan Lee, Customer Success/).click();
      await button(/^Mon,/).waitFor();
      await snapshot('week');
      await button(/^Mon,/).click();
      await page.getByLabel('Minutes',{exact:true}).fill('25');
      await page.getByLabel('Reason',{exact:true}).fill('Approved support shift extension');
      await snapshot('change');
      await button('Send for approval').click();
      await text('Sent for Manager approval').waitFor();
      if (width>600) {
        await text('More').click();
        await button('Settings').click();
        await page.getByRole('checkbox',{name:'Manager',exact:true}).click();
        await page.getByText('Elena Cruz',{exact:true}).filter({visible:true}).first().waitFor();
        await nav('Approvals');
        await button(/Jordan Lee.*Time adjustment/).click();
        await text('Approved support shift extension').waitFor();
        await button('Approve').click();
        await button(/Jordan Lee.*Time adjustment/).waitFor({state:'hidden'});
        await nav('Timesheets');
        await button(/Jordan Lee, Customer Success/).click();
        await button(/^Mon,.*\+25m/).waitFor();
        await button(/^Tue,/).click();
        await page.getByLabel('Minutes',{exact:true}).fill('15');
        await page.getByLabel('Reason',{exact:true}).fill('Manager confirmed additional time');
        await button('Apply adjustment').click();
        await text('Adjustment applied').waitFor();
        await snapshot('approved');
      }
      await nav('Payroll audits');
      await page.getByRole('tab',{name:'Working hours',exact:true}).last().waitFor();
      await page.getByRole('tab',{name:'Completed audits',exact:true}).last().click();
      await button(/Jordan Lee.*Verified/).waitFor();
      await snapshot('audits');
      await button('Filters').click();
      await fill('Name','Jordan');
      await fill('Manager','Maya');
      await button('Apply filters').click();
      await button(/Jordan Lee.*Verified/).click();
      await snapshot('audit-detail');
      assert.doesNotMatch(await page.locator('body').innerText(),/₱|Gross pay|Withholding|Net pay/i);
      if (width === 390) {
        await page.goto(origin + '/my-team', { waitUntil: 'domcontentloaded' });
        await button(/Jordan Lee, Customer Success Specialist/).click();
        await page.getByRole('tab', { name: 'Payroll audits', exact: true }).last().click();
        await text('Verified').last().waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(), /₱|Gross pay|Withholding|Net pay|Emergency contact/i);
      }
      await page.close();
      if (width === 1440) {
        const staff = await browser.newPage({ viewport: { width, height: 940 }, locale: 'en-US', reducedMotion: 'reduce' });
        staff.setDefaultTimeout(12000);
        await staff.clock.install({time: new Date('2026-12-28T05:00:00Z')});
        await staff.addInitScript(() => localStorage.setItem('nforce.preferences.v2', JSON.stringify({
          backend: 'demo', persona: 'staff', locale: 'en', reduceMotion: true
        })));
        await staff.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
        await staff.goto(origin);
        await staff.getByRole('link', { name: /^Timesheets(,|$)/ }).first().click();
        const submit = staff.getByRole('button', { name: 'Submit for approval', exact: true });
        await submit.click();
        await staff.getByText('Submitted', { exact: true }).last().waitFor();
        await submit.waitFor({ state: 'hidden' });
        await staff.close();
      }
      console.log('Passed workforce acceptance at '+width+'px');
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
