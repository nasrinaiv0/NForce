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
    for (const width of [1440,390]) {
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
        backend:'demo', persona:'owner',locale:'en',reduceMotion:true
      })));
      const snapshot = async name=>{
        await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:path.join(out, width+'-'+name+'.png')});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth+1),name+' overflow');
        assert.deepEqual(errors, []);
      };
      const button = name=>page.getByRole('button',{name,exact:typeof name==='string'}).last();
      const text = name=>page.getByText(name,{exact:true}).last();
      const fill = (label,value)=>page.getByLabel(label,{exact:true}).last().fill(value);
      await page.goto(origin+'/more/crm', {waitUntil:'domcontentloaded'});
      await button('New deal').click({timeout:30000});
      await fill('Name','Renewal test');
      await fill('Account','Bayside test');
      await fill('Amount (PHP)','121.40');
      await fill('Close date','2027-02-02');
      await button('Save').click();
      await button(/Renewal test, Bayside test/).click();
      await page.getByText(/Created · Lead/).last().waitFor();
      await fill('Name','Updated test');
      await button('Save').click();
      await button(/Updated test, Bayside test/).waitFor();
      await snapshot('deals');
      await page.goto(origin+'/more/admin', {waitUntil:'domcontentloaded'});
      await text('Calendar & pay rules').click();
      await text('Vacation').click();
      await fill('New-hire credit (days)','18');
      await button('Save').click();
      await text('New-hire credit (days) · 18').waitFor();
      await button('Add holiday').click();
      await fill('Holiday','Sample holiday');
      await fill('Date','2027-02-03');
      await button('Save').click();
      await text('Sample holiday').click();
      await fill('Holiday','Updated holiday');
      await button('Save').click();
      await text('Updated holiday').waitFor();
      await snapshot('calendar');
      await page.goto(origin+'/clock', {waitUntil:'domcontentloaded'});
      await page.locator('[data-testid^=clock-]').first().waitFor();
      await page.locator('[data-testid^=clock-]').first().click({trial:true});
      await snapshot('clock');
      await page.close();
      console.log('Passed operations acceptance at '+width+'px');
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
