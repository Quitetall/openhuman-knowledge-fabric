import type { Metadata } from 'next';
import { webCaller } from '../../lib/session';
import { answeringModelConfigured } from '../agent/answer';
import { YourModel } from './your-model';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your model' };

/**
 * `/your-model`: the model on this computer that answers Ask for the person using it (ADR 0046
 * decision 5). Everything here happens in the browser, for this device: find Ollama or LM Studio
 * on this computer, pick a model, test it, forget it. The server keeps nothing of the choice.
 */
export default async function YourModelPage() {
  await webCaller('/your-model');
  return (
    <main className="kf-page kf-page-narrow">
      <h1 className="kf-title">Your model</h1>
      <p className="kf-lede">
        Ask can be answered by an AI model running on this computer. For each question it is given
        only the records you can already read, it runs here, and its answer is checked against those
        records before you see it. An answer that points to something it wasn’t given is not shown.
      </p>
      <YourModel organizationModel={answeringModelConfigured()} />
    </main>
  );
}
