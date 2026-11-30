// 「質問」のタブで質問し、パイプラインごとの回答と根拠が出るまでを流す（up --seed の後に使う）
export default async function ({ page, shot }) {
  await page.getByTestId('tab-ask').click();
  await page.getByTestId('ask-input').fill('ノートPCの貸出期間は？');
  await page.getByTestId('ask-button').click();
  await page.getByTestId('answer').first().waitFor();
  console.log(`回答の行：${await page.getByTestId('answer-row').count()} 件`);
  console.log(`最初の回答：${(await page.getByTestId('answer').first().innerText()).slice(0, 80)}`);
  await page.mouse.move(0, 0);
  await shot('ask.png');
}
