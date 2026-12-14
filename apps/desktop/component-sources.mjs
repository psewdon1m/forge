const source = (name, url, size, sha256) => ({ name, url, size, sha256 });
const wheel = (name, key, size, sha256) =>
  source(name, 'https://files.pythonhosted.org/packages/' + key + '/' + name, size, sha256);

export const embeddedPython = source('python.zip', 'https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip', 10941233,
  '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0');
export const apacheLicense = source('LICENSE.txt', 'https://www.apache.org/licenses/LICENSE-2.0.txt', 11358,
  'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30');
export const imageWheels = [
  wheel('flatbuffers-25.12.19-py2.py3-none-any.whl', 'e8/2d/d2a548598be01649e2d46231d151a6c56d10b964d94043a335ae56ea2d92', 26661, '7634f50c427838bb021c2d66a3d1168e9d199b0607e6329399f04846d42e20b4'),
  wheel('numpy-2.4.4-cp313-cp313-win_amd64.whl', '57/fb/48649b4971cde70d817cf97a2a2fdc0b4d8308569f1dd2f2611959d2e0cf', 12317311, '5c70f1cc1c4efbe316a572e2d8b9b9cc44e89b95f79ca3331553fbb63716e2bf'),
  wheel('onnxruntime-1.30.0-cp313-cp313-win_amd64.whl', '3c/dd/c57c529dbc6dd55eca24b12cfbeab1b6a690de72083824eca689085f55b0', 14311378, '4b63041bd623a9a9ac5e353948436c6fa7f43edd12d6b4a4ebc340bca959ba93'),
  wheel('packaging-26.4-py3-none-any.whl', 'ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56', 140049, '81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2'),
  wheel('pillow-13.0.0-cp313-cp313-win_amd64.whl', 'd7/ed/1b16fb66a37e1b9e41370b93b2c614c7da761a5b2a41dc333f7af4639962', 7284777, '9dda0788a9932776a75d8bcc020076edc308ce2508b51f6739a45e3158b3fc42'),
  wheel('protobuf-7.36.2-cp310-abi3-win_amd64.whl', '8a/55/b77bda4e5e5f5971fb51b07663694690e9afdb9402136c16a522bd621cad', 456514, 'a300819d441e078a5608c0d3c709796bb548136058fda017ae51d425b44fd353'),
];

const owl = 'https://huggingface.co/Xenova/owlvit-base-patch32/resolve/b75f4e52949639c3bb0b96546ea4149482f6e7ef/';
export const vocabularyFiles = [
  source('owlvit.onnx', owl + 'onnx/model_quantized.onnx?download=true', 155431700, '06af49bd5db977936bcddad2b45d0031072673517579d15b8cb42bf015a94156'),
  source('tokenizer.json', owl + 'tokenizer.json', 2224253, '50b24e94079fb11cb1503f65fef0ed08044186a1cd118c79683991554d9a5b23'),
  source('tokenizer_config.json', owl + 'tokenizer_config.json', 925, '2c49c1bc8de9f6f5189fb3e6cbadfe656431174a83064be3aac4f6e0f131f7d0'),
  { name: 'tokenizers.tgz', url: 'https://registry.npmjs.org/@huggingface/tokenizers/-/tokenizers-0.2.0.tgz', size: 87011,
    sha512: 'LidMHe1FpcSYH4vcSjXooda34pC0M8m1gmDOv7SQi6Iv+ib1zX7J3sHBCC9/3FPCkn2k1b55FneVqMRxrr99pg==' },
  apacheLicense,
];

export const whisperFiles = [
  source('whisper.zip', 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip', 3968674, 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d'),
  source('ggml-tiny.bin', 'https://huggingface.co/ggerganov/whisper.cpp/resolve/80da2d8bfee42b0e836fc3a9890373e5defc00a6/ggml-tiny.bin?download=true', 77691713, 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21'),
  source('whisper-license.txt', 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.8.3/LICENSE', 1078,
    'e562a2ddfaf8280537795ac5ecd34e3012b6582a147ef69ba6a6a5c08c84757d'),
  source('whisper-model-license.txt', 'https://raw.githubusercontent.com/openai/whisper/v20250625/LICENSE', 1063,
    'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d'),
];
export const whisperBinaries = ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll'];

export const usdWheel = wheel('usd_core-26.8-cp313-none-win_amd64.whl', 'ca/54/83e0f3810f74c88a85a56dc9cf950bc7b74a342cea3d5c4e441b3a11b4bb', 13888333,
  '8de2d62f148d11a33936634b9e43ded9c691ce565430218b606e8235bdb9cbf2');
