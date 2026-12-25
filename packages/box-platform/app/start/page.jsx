// Step 1 of the rebuild: the page only has its heading. Step 2 builds the rest.
export const metadata = { title: 'Get started · omakase-box' };

export default function Page() {
  return (
    <header className="center" style={{ paddingTop: 40 }}>
      <h1>Set up once. Then just ask.</h1>
    </header>
  );
}
